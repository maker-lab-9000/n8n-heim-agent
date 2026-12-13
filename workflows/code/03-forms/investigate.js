// Form answers -> HLA 20 inputs. Field labels are the keys.
const f = $input.first().json;
const code = String(f['Incident code (optional)'] || '').trim();
return [{ json: { target: code || f['What to investigate'], range: f['Look back'] || '', symptoms: String(f['What do you see?'] || '').slice(0, 2000) } }];
