# omzza-edge-test: Claude வழிகாட்டி

OmzzaCloud Edge Full Stack-ஐச் சோதிக்கும் இருக்கை முன்பதிவு demo (விவரம்: `README.md`).

- **மொழி:** விளக்கங்கள், பதில்கள் தமிழில். Code, commands ஆங்கிலத்தில். Code comments தமிழில். UI உரை ஆங்கிலம்.
- **Commit / push:** பயனர் கேட்டால் மட்டும்.
- **Edge மட்டும்:** `backend/src/`-இல் Node-only modules (`node:fs`, `node:sqlite`, `pg`, native modules) கூடாது. உள்ளூர் emulator `backend/dev/`-இல் மட்டும். மாற்றத்துக்குப் பின் `npm run bundle-check`.
- **Edge Database:** SQLite dialect. பல மாற்றங்கள் → `db.batch([...])` (transaction). Bound parameters ஒரு query-க்கு ≤ 100.
- **இருக்கைப் போட்டி:** `seat_locks` PRIMARY KEY-ஐ நம்பியுள்ளது. "booked" locks-ஐ ஒருபோதும் நீக்கக் கூடாது. Hold நிலை மாற்றங்கள் `WHERE status = …` நிபந்தனையுடன் மட்டும்.
- **பணம் போலியானது.** உண்மையான payment / SMS / email சேவைகள் கூடாது.
- **Secrets:** env-இல் மட்டும் (`ADMIN_TOKEN`). Logs, responses-இல் மதிப்புகள் கூடாது. Emails `maskEmail`. Tickets SVG-இல் பயனர் உரை `escapeXml`. Poster uploads PNG / JPEG / WebP மட்டும் (SVG கூடாது).
- **சரிபார்ப்பு:** `npm test`, `npm run typecheck`, `npm run build`, `npm run bundle-check`. UI மாற்றம் → 390 / 768 / 1366px (page-இல் பக்கவாட்டு scroll இல்லை; seat map உள்ளே scroll).
