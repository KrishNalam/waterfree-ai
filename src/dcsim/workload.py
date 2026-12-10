"""Workload: seeded inference curve, feasible training-job generator, device-local deadline-safe scheduler.

The deadline guard lives in :class:`JobScheduler` (the cluster's own scheduler), not in the controller: the
controller may only ask to *defer* training, and a job whose latest start has arrived is started regardless.
Together with :func:`generate_jobs` (every schedule is capacity-feasible) this makes AC17 hold under any
``defer`` sequence.
"""

from __future__ import annotations

import math
import random
from collections.abc import Sequence
from datetime import datetime

from dccore import constants as C
from dccore.contracts import TrainingJob

_MIN_PER_DAY = 1440
# Inference never exceeds the capacity left once the training reservation is taken (550 kW by default),
# so inference + training can never exceed IT_CAPACITY_KW.
_INFERENCE_MAX_KW = C.IT_CAPACITY_KW - C.TRAINING_CAPACITY_KW
_NOISE_CLIP_SD = 4.0


def generate_jobs(seed: int, horizon_min: int, scale: float = 1.0) -> tuple[TrainingJob, ...]:
    """Poisson training-job arrivals, thinned so that every schedule is feasible.

    A candidate is accepted only if the summed power of accepted jobs whose ``[arrival, deadline)`` window
    covers any minute of its own window stays within ``TRAINING_CAPACITY_KW``; since a job always runs inside
    its window, total training power can then never exceed the capacity, however jobs are started. Only jobs
    with ``deadline <= horizon_min`` are produced. Uses only ``random.Random(seed)``. ``scale`` (site IT capacity
    / ``IT_CAPACITY_KW``) multiplies every job's power and the capacity cap; the RNG draws are unchanged.
    """
    rng = random.Random(seed)
    rate = C.TRAINING_ARRIVALS_PER_DAY / _MIN_PER_DAY
    dur_lo, dur_hi = C.TRAINING_DURATION_MIN_RANGE
    slack_lo, slack_hi = C.TRAINING_SLACK_MIN_RANGE
    capacity_kw = C.TRAINING_CAPACITY_KW * scale
    window_load = [0.0] * max(horizon_min, 0)  # Σ power of accepted jobs whose window covers each minute
    jobs: list[TrainingJob] = []
    t = 0.0
    while True:
        t += rng.expovariate(rate)
        arrival = int(t)
        if arrival >= horizon_min:
            break
        # draw every attribute before deciding, so the stream does not depend on acceptance
        duration = rng.randint(dur_lo, dur_hi)
        slack = rng.randint(slack_lo, slack_hi)
        power = float(rng.choice(C.TRAINING_POWER_CHOICES_KW)) * scale
        deadline = arrival + duration + slack
        if deadline > horizon_min:
            continue
        if max(window_load[arrival:deadline]) + power > capacity_kw:
            continue
        for k in range(arrival, deadline):
            window_load[k] += power
        jobs.append(TrainingJob(len(jobs), arrival, duration, deadline, power))
    return tuple(jobs)


class InferenceLoad:
    """Diurnal inference power: base + amp·cos(2π(h−peak)/24) + AR(1) noise (seeded, order-independent)."""

    def __init__(self, seed: int, lon: float, scale: float = 1.0):
        self._scale = scale
        self._rng = random.Random(seed)
        self._offset_h = round(lon / 15)
        self._noise: list[float] = []

    def _noise_at(self, m: int) -> float:
        sd = C.INFERENCE_NOISE_SD_KW
        rho = C.INFERENCE_NOISE_AR
        innov_sd = sd * math.sqrt(1 - rho * rho)  # keeps the process stationary with SD = sd
        while len(self._noise) <= m:
            if not self._noise:
                x = self._rng.gauss(0.0, sd)
            else:
                x = rho * self._noise[-1] + self._rng.gauss(0.0, innov_sd)
            self._noise.append(x)
        clipped = max(-_NOISE_CLIP_SD * sd, min(_NOISE_CLIP_SD * sd, self._noise[m]))
        return clipped * self._scale  # same draws as M1, then scaled

    def kw(self, m: int, t: datetime) -> float:
        """Inference kW during minute ``m`` whose UTC time is ``t`` (deterministic per seed)."""
        hour_local = (t.hour + t.minute / 60 + self._offset_h) % 24
        base = C.INFERENCE_BASE_KW + C.INFERENCE_AMP_KW * math.cos(
            2 * math.pi * (hour_local - C.INFERENCE_PEAK_HOUR_LOCAL) / 24
        )
        return max(0.0, min(_INFERENCE_MAX_KW * self._scale, base * self._scale + self._noise_at(m)))


class JobScheduler:
    """Device-local EDF scheduler with a latest-start guard; jobs are never pre-empted.

    ``step(m, defer)`` must be called for consecutive minutes. A released, waiting job starts when
    ``not defer`` (earliest deadline first, while capacity allows) or when ``m >= deadline - duration``
    (its latest start, which is unconditional), so every job finishes by its deadline.
    """

    def __init__(self, jobs: Sequence[TrainingJob], capacity_kw: float = C.TRAINING_CAPACITY_KW):
        self._capacity_kw = capacity_kw
        self._pending = sorted(jobs, key=lambda j: (j.arrival_min, j.id))  # not yet released
        self._waiting: list[TrainingJob] = []  # released, not started
        self._running: dict[int, TrainingJob] = {}
        self._total = len(jobs)
        self.all_jobs: tuple[TrainingJob, ...] = tuple(jobs)
        self._deadline = {j.id: j.deadline_min for j in jobs}
        self.start_min: dict[int, int] = {}
        self.finish_min: dict[int, int] = {}
        self._last_m: int | None = None
        self.running = 0
        self.waiting = 0
        # device-truth training meters, valid for the END of the last stepped minute
        self.backlog_kwh = 0.0
        self.min_slack_min = _MIN_PER_DAY
        self.deferred_min_cum = 0
        self.missed_cum = 0

    def step(self, m: int, defer: bool) -> float:
        """Advance to minute ``m``; return the training kW drawn during that minute."""
        if self._last_m is not None and m <= self._last_m:
            raise ValueError(f"JobScheduler.step must advance: got m={m} after {self._last_m}")
        self._last_m = m
        self._retire(m)
        while self._pending and self._pending[0].arrival_min <= m:
            self._waiting.append(self._pending.pop(0))
        self._waiting.sort(key=lambda j: (j.deadline_min, j.id))  # EDF
        power = sum(j.power_kw for j in self._running.values())
        # 1) latest-start guard: not deferrable, regardless of capacity or the controller
        for job in [j for j in self._waiting if m >= j.deadline_min - j.duration_min]:
            self._start(job, m)
            power += job.power_kw
        # 2) otherwise start in EDF order while the training capacity allows
        if not defer:
            for job in list(self._waiting):
                if power + job.power_kw <= self._capacity_kw:
                    self._start(job, m)
                    power += job.power_kw
        self.waiting = len(self._waiting)
        # `running` counts the jobs drawing power during minute m (consistent with the returned kW),
        # then jobs whose last minute is m finish at the end of m
        self.running = len(self._running)
        self._retire(m + 1)
        self._update_meters(m, defer)
        return power

    def _update_meters(self, m: int, defer: bool) -> None:
        """Meters at the end of minute ``m`` (running jobs have ``start + duration - (m + 1)`` minutes left)."""
        end = m + 1
        backlog = sum(j.power_kw * j.duration_min for j in self._waiting)
        backlog += sum(j.power_kw * (self.start_min[i] + j.duration_min - end) for i, j in self._running.items())
        self.backlog_kwh = max(0.0, backlog / 60.0)
        self.min_slack_min = min(
            (max(0, min(_MIN_PER_DAY, j.deadline_min - j.duration_min - end)) for j in self._waiting),
            default=_MIN_PER_DAY,
        )
        if defer:
            self.deferred_min_cum += len(self._waiting)  # still waiting although deferral was in force

    def _start(self, job: TrainingJob, m: int) -> None:
        self._waiting.remove(job)
        self._running[job.id] = job
        self.start_min[job.id] = m

    def _retire(self, now: int) -> None:
        for jid in [i for i, j in self._running.items() if self.start_min[i] + j.duration_min <= now]:
            job = self._running.pop(jid)
            self.finish_min[jid] = self.start_min[jid] + job.duration_min
            self.missed_cum += self.finish_min[jid] > job.deadline_min

    def report(self) -> dict:
        """``{"jobs","completed","missed_deadline","max_lateness_min"}``; lateness = finish − deadline.

        A job not yet finished whose deadline has already passed counts as missed (lateness so far).
        """
        now = 0 if self._last_m is None else self._last_m + 1
        missed = 0
        worst = 0
        for jid, fin in self.finish_min.items():
            late = fin - self._deadline[jid]
            missed += late > 0
            worst = max(worst, late)
        for job in [*self._running.values(), *self._waiting, *self._pending]:
            late = now - job.deadline_min
            missed += late > 0
            worst = max(worst, late)
        return {
            "jobs": self._total,
            "completed": len(self.finish_min),
            "missed_deadline": missed,
            "max_lateness_min": worst,
        }
