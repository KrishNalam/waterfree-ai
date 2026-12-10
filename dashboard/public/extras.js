(function () {
  var URL = 'https://poctpnihztnomhuwogba.supabase.co';
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBvY3RwbmloenRub21odXdvZ2JhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MzY1MDgsImV4cCI6MjExMjUxMjUwOH0.dAiWsACVZpotBrzfCynFBRuy7BIcHNULh-sJQGb1lKc';
  var CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';
  var root = document.getElementById('extras');
  if (!root) return;
  var css = '#extras{font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#c9d1d9;background:#0b0d10;border:1px solid #1f242b;padding:14px;margin:16px 0;text-transform:uppercase;letter-spacing:.06em}' +
    '#extras h4{margin:12px 0 6px;font-size:11px;color:#8b949e;font-weight:400}#extras .pres{color:#3fb950}' +
    '#extras table{width:100%;border-collapse:collapse}#extras td{padding:4px 6px;border-top:1px solid #1f242b}' +
    '#extras td.n{text-align:right;color:#3fb950;white-space:nowrap}#extras .m{color:#6e7681}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  root.innerHTML = '<div class="pres" id="x-pres">● — PEOPLE WATCHING RIGHT NOW</div>' +
    '<h4>BEST RUNS — LITRES OF WATER SAVED</h4><div id="x-lb" class="m">LOADING…</div>';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }

  function start() {
    var sb = window.supabase.createClient(URL, KEY);
    sb.auth.getSession().then(function (r) {
      return r.data.session || sb.auth.signInWithPassword({ email: 'demo-a@example.com', password: 'demo-a-password' });
    }).then(function () {
      var ch = sb.channel('waterfree-presence', { config: { presence: { key: 'v' + Math.random().toString(36).slice(2) } } });
      ch.on('presence', { event: 'sync' }, function () {
        var n = Object.keys(ch.presenceState()).length;
        document.getElementById('x-pres').textContent = '● ' + n + ' ' + (n === 1 ? 'PERSON' : 'PEOPLE') + ' WATCHING RIGHT NOW';
      }).subscribe(function (s) { if (s === 'SUBSCRIBED') ch.track({ at: Date.now() }); });
      function lb() {
        sb.from('run_leaderboard').select('*').order('saved_l', { ascending: false }).limit(5).then(function (r) {
          var el = document.getElementById('x-lb');
          if (r.error || !r.data || !r.data.length) { el.textContent = r.error ? 'UNAVAILABLE' : 'NO RUNS YET'; return; }
          el.innerHTML = '<table>' + r.data.filter(function (x) { return x.saved_l > 0; }).map(function (x, i) {
            return '<tr><td class="m">' + (i + 1) + '</td><td>' + esc(x.scenario_name || x.scenario_key) +
              ' <span class="m">' + esc(x.location_name) + '</span></td><td>' + esc(x.controller) +
              (x.status === 'running' ? ' <span class="m">(live)</span>' : '') + '</td><td class="n">' +
              Math.round(x.saved_l).toLocaleString() + ' L</td></tr>';
          }).join('') + '</table>';
        });
      }
      lb(); setInterval(lb, 15000);
    });
  }
  if (window.supabase) start();
  else { var s = document.createElement('script'); s.src = CDN; s.onload = start; document.head.appendChild(s); }
})();
