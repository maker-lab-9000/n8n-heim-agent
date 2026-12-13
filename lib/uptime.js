// Uptime Kuma -> alert records with hysteresis (2 polls down to fire, 2 up to resolve).
'use strict';

const FIRE_AFTER = 2;
const RESOLVE_AFTER = 2;
const UNREACHABLE_AFTER = 3;

function record(inv, host, name, status, nowIso, extra) {
  const e = inv.entities[host];
  const severity = e && (e.criticality === 'critical' || e.criticality === 'high') ? 'critical' : 'warning';
  return Object.assign({
    fingerprint: `${host}|uptime_down|${name}`, host, qid: 'uptime_down', name, category: 'availability', severity,
    metric: `UptimeKumaDown ${name}`, status, source: 'kuma', alertname: 'UptimeKumaDown', labels: { monitor: name },
    summary: `Uptime Kuma: ${name} is ${status === 'firing' ? 'down' : 'up again'}`, description: '',
    starts_at: status === 'firing' ? nowIso : null, ends_at: status === 'resolved' ? nowIso : null, generator_url: null,
  }, extra || {});
}

function kumaDecide(inv, monitors, prevState, nowIso) {
  const state = { monitors: Object.assign({}, (prevState && prevState.monitors) || {}), fail_polls: (prevState && prevState.fail_polls) || 0, kuma_alert_firing: !!(prevState && prevState.kuma_alert_firing) };
  const alerts = [];
  const unmapped = [];
  const ep = inv.global.endpoints.uptime_kuma || {};
  const kumaHost = ep.host && inv.entities[ep.host] ? ep.host : inv.global.environment.hypervisor;
  if (!monitors) {
    state.fail_polls += 1;
    if (state.fail_polls >= UNREACHABLE_AFTER && !state.kuma_alert_firing) {
      state.kuma_alert_firing = true;
      alerts.push(record(inv, kumaHost, 'uptime-kuma', 'firing', nowIso, { fingerprint: `${kumaHost}|kuma_unreachable|`, qid: 'kuma_unreachable', name: '', category: 'observability', severity: 'warning', metric: 'KumaUnreachable', alertname: 'KumaUnreachable', summary: `Uptime Kuma has not answered ${state.fail_polls} polls in a row` }));
    }
    return { state, alerts, unmapped, kuma_firing: firingMap(inv, state) };
  }
  if (state.kuma_alert_firing) alerts.push(record(inv, kumaHost, 'uptime-kuma', 'resolved', nowIso, { fingerprint: `${kumaHost}|kuma_unreachable|`, qid: 'kuma_unreachable', name: '', category: 'observability', severity: 'warning', alertname: 'KumaUnreachable', summary: 'Uptime Kuma answers again' }));
  state.fail_polls = 0;
  state.kuma_alert_firing = false;
  const skip = new Set((inv.policies && inv.policies.on_demand_monitors) || []);
  const present = new Set();
  for (const m of monitors) {
    if (skip.has(m.name)) { delete state.monitors[m.name]; continue; }
    present.add(m.name);
    const host = inv.index.by_kuma[m.name] || 'unknown';
    if (host === 'unknown') unmapped.push(m.name);
    const st = Object.assign({ down: 0, up: 0, firing: false }, state.monitors[m.name]);
    const desc = `${m.type} ${m.url || m.hostname || ''}`.trim();
    // The inventory now maps a firing monitor elsewhere (state from before it was mapped has no host: unknown):
    // close the alert where it fired and reopen it on the right host.
    if (st.firing && (st.host || 'unknown') !== host) {
      alerts.push(record(inv, st.host || 'unknown', m.name, 'resolved', nowIso, { summary: `Uptime Kuma: ${m.name} now belongs to ${host}` }));
      if (m.status === 1) st.firing = false;
      else alerts.push(record(inv, host, m.name, 'firing', nowIso, { description: desc }));
    }
    if (m.status === 0) {
      st.down += 1; st.up = 0;
      if (st.down >= FIRE_AFTER && !st.firing) { st.firing = true; alerts.push(record(inv, host, m.name, 'firing', nowIso, { description: desc })); }
    } else if (m.status === 1) {
      st.up += 1; st.down = 0;
      if (st.firing && st.up >= RESOLVE_AFTER) { st.firing = false; alerts.push(record(inv, host, m.name, 'resolved', nowIso)); }
    }
    st.host = host;
    state.monitors[m.name] = st;
  }
  for (const name of Object.keys(state.monitors)) {
    if (present.has(name)) continue;
    if (state.monitors[name].firing) alerts.push(record(inv, state.monitors[name].host || inv.index.by_kuma[name] || 'unknown', name, 'resolved', nowIso, { summary: `Uptime Kuma: monitor ${name} was removed or paused` }));
    delete state.monitors[name];
  }
  return { state, alerts, unmapped, kuma_firing: firingMap(inv, state) };
}

function firingMap(inv, state) {
  const out = {};
  for (const [name, st] of Object.entries(state.monitors)) if (st.firing) out[`${st.host || inv.index.by_kuma[name] || 'unknown'}|uptime_down|${name}`] = true;
  return out;
}

module.exports = { kumaDecide }; // @node-only
