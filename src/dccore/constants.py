"""Physics / sizing constants. The single home of every shared number (ARCH: dccore.constants).

All energy in kW / kWh, temperature in °C, time in UTC. Values are the documented defaults; never tune
them to make a test pass.
"""

from __future__ import annotations

# --- Clock (SPEC) -----------------------------------------------------------------------------------
PHYSICS_STEP_S = 60  # SPEC clock
CONTROL_STEP_MIN = 5  # SPEC clock
STALE_AFTER_MIN = 15  # SPEC: > 3 control steps without readings

# --- Water ------------------------------------------------------------------------------------------
LATENT_HEAT_MJ_PER_KG = 2.26  # latent heat of vaporisation of water
WATER_EVAP_L_PER_KWH = 3.6 / LATENT_HEAT_MJ_PER_KG  # 1 kWh = 3.6 MJ; 1 kg ≈ 1 L
TOWER_COC = 5  # cycles of concentration, typical 3-6 (US DOE FEMP cooling-tower best practices)
TOWER_WATER_MULTIPLIER = 1 + 1 / (TOWER_COC - 1)  # blowdown = evaporation/(COC-1); drift neglected (<0.01 %)
WATER_FACTOR_L_PER_KWH = WATER_EVAP_L_PER_KWH * TOWER_WATER_MULTIPLIER  # ≈ 1.991, shown on dashboard + README

# --- Data centre workload ---------------------------------------------------------------------------
IT_CAPACITY_KW = 1000  # SPEC sizing: 1 MW IT
INFERENCE_BASE_KW = 400  # synthetic diurnal curve (250-550 kW)
INFERENCE_AMP_KW = 150  # synthetic diurnal curve
INFERENCE_PEAK_HOUR_LOCAL = 15  # synthetic diurnal curve: local hour of peak
INFERENCE_NOISE_SD_KW = 15  # AR(1) noise, seeded
INFERENCE_NOISE_AR = 0.95  # AR(1) noise coefficient
TRAINING_CAPACITY_KW = 450  # IT_CAPACITY - max inference - margin
TRAINING_ARRIVALS_PER_DAY = 8  # Poisson
TRAINING_POWER_CHOICES_KW = (50, 100, 150)
TRAINING_DURATION_MIN_RANGE = (60, 360)  # uniform integer minutes
TRAINING_SLACK_MIN_RANGE = (120, 720)  # deadline = arrival + duration + slack

# --- Heat sinks -------------------------------------------------------------------------------------
LOOP_TEMP_C = 45  # SPEC: fixed heat-capture temperature (liquid loop)
GH_LOOP_CAPACITY_KW = 900  # greenhouse heat exchanger, >= design demand (see Sizing in ARCH)
GH_PUMP_KWE_PER_KWTH = 0.015  # assumption: pumping 1-2 % of heat moved (district-heating rule of thumb)
DRY_APPROACH_K = 5  # dry cooler usable while T_out <= LOOP_TEMP_C - approach = 40 °C
DRY_UA_KW_PER_K = 25  # capacity derates linearly with (LOOP_TEMP_C - approach - T_out)
DRY_MAX_KW = 600  # fan/coil limit; hybrid site: dry cooler alone cannot reject full IT load
DRY_FAN_KWE_PER_KWTH = 0.025  # assumption: dry-cooler fans 2-4 % of heat rejected
TOWER_FAN_KWE_PER_KWTH = 0.010  # assumption: tower fans + pumps ~1 %

# --- Greenhouse -------------------------------------------------------------------------------------
GH_FLOOR_M2 = 4000  # Sizing (ARCH)
GH_COVER_U_W_M2K = 4.0  # double-layer cover 0.7 Btu/h·ft²·°F (UW-Madison Extension greenhouse heat loss)
GH_COVER_TO_FLOOR = 1.3  # gutter-connected multispan cover/floor area ratio (assumption)
GH_AVG_HEIGHT_M = 4.0  # Venlo-type average height (assumption)
GH_INFILTRATION_ACH = 0.75  # 0.5-1.0 ACH for double-layer houses (UW-Madison Extension)
AIR_RHO_CP_J_M3K = 1206  # ρ·c_p of air at ~20 °C
# derived: floor × (U × ratio + ACH × height × ρcp / 3600) / 1000  ≈ 24.8 kW/K
GH_UA_KW_PER_K = (
    GH_FLOOR_M2
    * (GH_COVER_U_W_M2K * GH_COVER_TO_FLOOR + GH_INFILTRATION_ACH * GH_AVG_HEIGHT_M * AIR_RHO_CP_J_M3K / 3600)
    / 1000
)
# effective lumped C (air ≈ 5 + canopy/structure/top soil ≈ 25) — assumption, Gate-2 Q3
GH_HEAT_CAPACITY_KJ_PER_M2K = 30
SOLAR_TRANSMITTANCE = 0.70  # double-layer cover
SOLAR_SENSIBLE_FRACTION = 0.50  # ~half of absorbed radiation goes to transpiration (latent), assumption
VENT_MAX_ACH = 60  # 1 air change per minute summer ventilation (UF/IFAS EDIS AE030)
VENT_P_BAND_K = 2.0  # vent opens proportionally from vent setpoint to +2 K

# --- Backup boiler ----------------------------------------------------------------------------------
BOILER_CAPACITY_KW = 1200  # >= design demand + margin (backup must hold band alone)
BOILER_EFFICIENCY = 0.90  # modern gas boiler
BOILER_OFFSET_K = 1.0  # thermostat setpoint = heating setpoint - 1 K when DC heat is available
BOILER_P_BAND_K = 1.0  # proportional over 1 K (lead/lag: DC heat leads, gas backs up)
GAS_CO2_KG_PER_KWH = 0.202  # IPCC 2006 default for natural gas, 56.1 t CO2/TJ (estimate, labelled)

# --- Defaults (SPEC) --------------------------------------------------------------------------------
DEFAULT_HEATING_SETPOINT_C = 18
DEFAULT_BAND_LOW_C = 16
DEFAULT_BAND_HIGH_C = 28
DEFAULT_VENT_SETPOINT_C = 26
INITIAL_GH_TEMP_C = 18.0  # start-of-run greenhouse temperature

# --- M2: heat store (tank) --------------------------------------------------------------------------
WATER_RHO_KG_M3 = 1000  # water properties
WATER_CP_KJ_KGK = 4.186  # water properties
TANK_VOLUME_M3 = 300  # assumption: ~6 h of 900 kW, typical of district-heating day stores (Gate-2 Q3)
TANK_DELTA_T_K = 15  # 45 °C loop supply -> 30 °C greenhouse return (stratified tank)
TANK_CAPACITY_KWH = TANK_VOLUME_M3 * WATER_RHO_KG_M3 * WATER_CP_KJ_KGK * TANK_DELTA_T_K / 3600  # = 5232.5
TANK_MAX_KW = 900  # charge/discharge limit = greenhouse loop size
TANK_LOSS_FRAC_PER_H = 0.001  # standing loss ~2.4 %/day, insulated steel tank (assumption, Gate-2 Q3)
TANK_INITIAL_SOC_FRAC = 0.0  # starts empty (conservative: no free stored heat)

# --- M2: grid carbon --------------------------------------------------------------------------------
GRID_CO2_KG_PER_KWH = 0.045  # default when a scenario has none (Sweden, Ember 2023 national average; estimate)

# --- M2: weather forecast model ---------------------------------------------------------------------
FORECAST_HORIZON_H = 24  # MPC horizon
FORECAST_T_SD_K_1H = 0.5  # 2 m temperature error at lead 1 h (lead 0 = observed)
FORECAST_T_SD_K_24H = 1.5  # ... at lead 24 h (day-1 RMSE of global NWP ~ 1-1.5 K)
FORECAST_SW_REL_SD_1H = 0.10  # relative shortwave error at lead 1 h (assumption)
FORECAST_SW_REL_SD_24H = 0.30  # relative shortwave error at lead 24 h (assumption)
FORECAST_ERR_AR = 0.9  # error correlation between consecutive lead hours

# --- M2: MPC ----------------------------------------------------------------------------------------
# MPC expected new training load: arrivals/day x mean(power) x mean(duration) / 1440
TRAINING_MEAN_KW = (
    TRAINING_ARRIVALS_PER_DAY
    * (sum(TRAINING_POWER_CHOICES_KW) / len(TRAINING_POWER_CHOICES_KW))
    * (sum(TRAINING_DURATION_MIN_RANGE) / 2)
    / 1440
)  # = 116.67
MPC_BLOCKS_MIN = (15, 15, 15, 15) + (60,) * 23  # 27 blocks = 24 h: fine first hour, hourly after
MPC_W_GAS_PER_KWH = 1.0  # per kWh of gas burned (objective unit: gas + net CO2 lead)
MPC_W_WATER_PER_L = 0.25  # per litre of tower water
MPC_W_ELEC_PER_KWH = 2.0  # per kWh of pump/fan electricity
MPC_W_COMFORT_PER_KH = 100.0  # per K.h below the heating setpoint
MPC_W_OVERHEAT_PER_KH = 20.0  # per K.h above the vent setpoint
MPC_W_LATE_PER_KWH = 50.0  # per kWh of training planned after the earliest waiting job's latest start
MPC_TERMINAL_VALUE_FRAC = 0.8  # stored heat at horizon end valued at 0.8 x the gas it would replace
MPC_ROUND_KW = 10  # command kW rounded to 10 kW so the command does not churn
MPC_LIVE_TIME_LIMIT_S = 1.0  # HiGHS time_limit in live mode only (batch: none)

# --- M2: operator override bounds -------------------------------------------------------------------
OVERRIDE_SETPOINT_MIN_C = 14  # slider range (mockup)
OVERRIDE_SETPOINT_MAX_C = 22


def as_dict() -> dict[str, float | int | str | list]:
    """Every UPPER_CASE constant, JSON-safe (tuples become lists). Stored in runs.constants and summaries."""
    out: dict[str, float | int | str | list] = {}
    for name, value in globals().items():
        if not name.isupper() or name.startswith("_"):
            continue
        out[name] = list(value) if isinstance(value, tuple) else value
    return out
