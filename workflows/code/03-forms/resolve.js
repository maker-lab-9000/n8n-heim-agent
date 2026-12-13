// Form answers -> agent_feedback_save() parameters (the Telegram dialog state is left untouched).
const inv = $('Config').first().json.inventory;
const f = $('Resolve form').first().json;
const fp = f['False positive?'] === 'yes';
const correct = { Yes: 'yes', Partly: 'partly', No: 'no' }[f['Was the agent\'s diagnosis correct?']] || null;
return [{ json: { code: String(f['Incident code'] || '').trim().toUpperCase(), p: { save: {
  diagnosis_correct: correct, false_positive: fp, actual_root_cause: f['Actual root cause'] || null, resolution: f['What fixed it'] || null,
  status: 'resolved', mute_days: fp ? ((inv.policies || {}).mute_days_on_false_positive || 90) : 0 }, user_id: 'form' } } }];
