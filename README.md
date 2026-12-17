<div align="center">

# 🤖 Web Agency Agents

### Multi-Agent CRM for Local Businesses

An AI team that finds local businesses without a website using real data, verifies their contact details,
drafts personalized messages and offers, and evaluates incoming replies.

![Node.js](https://img.shields.io/badge/Node.js_22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-000000?style=for-the-badge&logo=ollama&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp_API-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)

</div>

> [!IMPORTANT]
> **No agent ever sends a message on its own.** Every outgoing message, offer and deal lands on the approval desk first.

---

## 👥 The Agent Team

| Agent | Role | Source |
|---|---|---|
| 🔎 **Arda** | Business research | OpenStreetMap (free) or Google Places API; manual or CSV import from the panel |
| ✅ **Ceren** | Contact verification | Number from the source record; source and date are logged, mobile numbers require approval |
| ✉️ **Mert** | First contact | Duplicate and opt-out checks, then a personalized draft (at most one follow-up) |
| 📥 **Zeynep** | Inbound messages | WhatsApp Cloud API webhook or replies pasted into the panel; classification and hand-off |
| 💼 **Kaan** | Offers & negotiation | Picks the right package; prices come from the configured packages, never from the model |

## ✨ Features

- 🗄️ Local SQLite CRM with audit log and opt-out list
- 🛡️ KVKK (Turkish GDPR) compliant deletion requests and automatic retention cleanup
- 🧠 Choice of local (Ollama) or cloud (Claude) language model
- 💬 Manual sending mode or WhatsApp Business Cloud API integration

## 🚀 Installation

```bash
npm install
cp .env.example .env
```

On Windows, use `copy .env.example .env` for the second command. Then fill in `.env`:

| Variable | Description |
|---|---|
| `AI_PROVIDER` | `ollama` (default, free) or `claude` |
| `OLLAMA_MODEL` | Defaults to `qwen3.5:9b` (`ollama pull qwen3.5:9b`) |
| `ANTHROPIC_API_KEY` | Optional; for `AI_PROVIDER=claude` or `WEB_CHECK=claude` |
| `GOOGLE_PLACES_API_KEY` | Optional; falls back to OpenStreetMap when empty |
| `WHATSAPP_*` | Optional; manual sending mode when empty |

Start with `npm start`, or double-click `baslat.bat` on Windows.

Dashboard: **http://localhost:3000**

## 📖 Usage

1. In the **Settings** tab, enter your packages, payment, delivery and maintenance terms.
2. Type a sector and city (e.g. *Hair salon, İzmir Bornova*) and start the search.
3. Review and approve number checks, messages and offers on the approval desk.
4. In manual mode, open the message in WhatsApp and send it yourself; paste incoming replies into the CRM record.

## 💬 WhatsApp Cloud API

- Business-initiated messages require a Meta-approved template; free-form text is allowed only within 24 hours of the customer's last message.
- The webhook endpoint is `/webhook`. Expose it with a tunnel, e.g. `cloudflared tunnel --url http://localhost:3000`.
- `WHATSAPP_APP_SECRET` must be set for signature verification.

## ⚖️ Legal Notes (Türkiye)

> [!CAUTION]
> This section is not legal advice; verify before use.

- **Law No. 6563 / IYS:** Every message includes an opt-out path; anyone who opts out is permanently removed.
- **KVKK:** Mobile numbers require approval, deletion requests are applied with one click, and the opt-out list stores only hashes.
- **Google Maps Platform:** Discarded Places records are purged within 30 days.

## 📁 Project Structure

```
├── src/
│   ├── server.js      dashboard server, approval/sending flow, webhook
│   ├── agents.js      logic of the five agents
│   ├── db.js          CRM database, opt-out list, audit log
│   ├── llm.js         language model layer (Ollama / Claude)
│   ├── sitecheck.js   website check
│   ├── osm.js         OpenStreetMap search
│   ├── places.js      Google Places API
│   └── whatsapp.js    WhatsApp Cloud API
└── public/
    └── index.html     admin dashboard
```

`data/crm.db` is created automatically on first run and is not committed.

> [!NOTE]
> The dashboard and agent messages are in Turkish, as the system targets businesses in Türkiye.

## 📄 License

Distributed under the [MIT](LICENSE) License.

---

<div align="center">

**RERO** · Diyarbakır, Türkiye

[![GitHub](https://img.shields.io/badge/GitHub-WHY--RERO-181717?style=flat-square&logo=github)](https://github.com/WHY-RERO)
[![Web](https://img.shields.io/badge/Web-why--reronuzzz.com-0A66C2?style=flat-square&logo=googlechrome&logoColor=white)](https://why-reronuzzz.com)

</div>
