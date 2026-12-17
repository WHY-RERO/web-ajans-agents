<div align="center">

# 🤖 Web Ajans Ajanları

### Yerel İşletmeler İçin Çok Ajanlı CRM

Web sitesi olmayan yerel işletmeleri gerçek verilerle bulan, iletişim bilgisini doğrulayan,
kişiye özel mesaj ve teklif hazırlayan, gelen yanıtları değerlendiren bir yapay zekâ ekibi.

![Node.js](https://img.shields.io/badge/Node.js_22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-000000?style=for-the-badge&logo=ollama&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp_API-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)

</div>

> [!IMPORTANT]
> **Hiçbir ajan kendi başına mesaj göndermez.** Giden her mesaj, teklif ve anlaşma önce onay masasına düşer.

---

## 👥 Ajan Ekibi

| Ajan | Görev | Kaynak |
|---|---|---|
| 🔎 **Arda** | İşletme araştırma | OpenStreetMap (ücretsiz) veya Google Places API; panelden elle ya da CSV ile ekleme |
| ✅ **Ceren** | İletişim doğrulama | Kaynak kaydındaki numara; kaynak ve tarih kaydedilir, cep numaraları onaya düşer |
| ✉️ **Mert** | İlk temas | Mükerrer kayıt ve ret listesi kontrolü, ardından kişiye özel taslak (en fazla 1 takip) |
| 📥 **Zeynep** | Gelen mesajlar | WhatsApp Cloud API webhook'u veya panele yapıştırılan yanıtlar; sınıflandırma ve devretme |
| 💼 **Kaan** | Teklif ve pazarlık | İhtiyaca uygun paket seçimi; fiyatı model değil, ayarlardaki paket fiyatı belirler |

## ✨ Özellikler

- 🗄️ Yerel SQLite CRM, denetim kaydı ve ret listesi
- 🛡️ KVKK uyumlu silme talebi ve otomatik saklama süresi temizliği
- 🧠 Yerel (Ollama) veya bulut (Claude) dil modeli seçimi
- 💬 Elle gönderim modu ya da WhatsApp Business Cloud API entegrasyonu

## 🚀 Kurulum

```bash
npm install
cp .env.example .env
```

Windows'ta ikinci komut yerine `copy .env.example .env` kullanın. Ardından `.env` dosyasını doldurun:

| Değişken | Açıklama |
|---|---|
| `AI_PROVIDER` | `ollama` (varsayılan, ücretsiz) veya `claude` |
| `OLLAMA_MODEL` | Varsayılan `qwen3.5:9b` (`ollama pull qwen3.5:9b`) |
| `ANTHROPIC_API_KEY` | İsteğe bağlı; `AI_PROVIDER=claude` veya `WEB_CHECK=claude` için |
| `GOOGLE_PLACES_API_KEY` | İsteğe bağlı; boşsa OpenStreetMap kullanılır |
| `WHATSAPP_*` | İsteğe bağlı; boşsa elle gönderim modu |

Başlatmak için `npm start` komutunu çalıştırın veya Windows'ta `baslat.bat` dosyasına çift tıklayın.

Panel: **http://localhost:3000**

## 📖 Kullanım

1. **Ayarlar** sekmesinde paketleri, ödeme, teslim ve bakım koşullarını girin.
2. Sektör ve şehir yazın (örn. *Kuaför, İzmir Bornova*) ve aramayı başlatın.
3. Onay masasındaki numara kontrollerini, mesajları ve teklifleri inceleyip onaylayın.
4. Elle gönderim modunda mesajı WhatsApp'ta açıp kendiniz gönderin; gelen yanıtı CRM kaydına yapıştırın.

## 💬 WhatsApp Cloud API

- İşletmenin başlattığı mesajlarda Meta onaylı şablon zorunludur; serbest metin yalnızca müşterinin son mesajından sonraki 24 saat içinde gönderilebilir.
- Webhook adresi `/webhook`'tur. Dışarı açmak için bir tünel kullanın, örneğin `cloudflared tunnel --url http://localhost:3000`.
- İmza doğrulaması için `WHATSAPP_APP_SECRET` mutlaka girilmelidir.

## ⚖️ Hukuki Notlar (Türkiye)

> [!CAUTION]
> Bu bölüm hukuki görüş değildir; kullanmadan önce teyit edin.

- **6563 sayılı Kanun / İYS:** Her mesajda ret yolu belirtilir; ret yazanlar kalıcı olarak listeden çıkarılır.
- **KVKK:** Cep numaraları onaya düşer, silme talebi tek tuşla uygulanır, ret listesinde yalnızca hash tutulur.
- **Google Maps Platform:** Elenen Places kayıtları en geç 30 günde temizlenir.

## 📁 Proje Yapısı

```
├── src/
│   ├── server.js      panel sunucusu, onay/gönderim akışı, webhook
│   ├── agents.js      beş ajanın mantığı
│   ├── db.js          CRM veritabanı, ret listesi, denetim kaydı
│   ├── llm.js         dil modeli katmanı (Ollama / Claude)
│   ├── sitecheck.js   web sitesi kontrolü
│   ├── osm.js         OpenStreetMap araması
│   ├── places.js      Google Places API
│   └── whatsapp.js    WhatsApp Cloud API
└── public/
    └── index.html     yönetim paneli
```

`data/crm.db` ilk çalıştırmada otomatik oluşturulur ve depoya eklenmez.

## 📄 Lisans

[MIT](LICENSE) lisansı ile dağıtılmaktadır.

---

<div align="center">

**RERO** · Diyarbakır, Türkiye

[![GitHub](https://img.shields.io/badge/GitHub-WHY--RERO-181717?style=flat-square&logo=github)](https://github.com/WHY-RERO)
[![Web](https://img.shields.io/badge/Web-why--reronuzzz.com-0A66C2?style=flat-square&logo=googlechrome&logoColor=white)](https://why-reronuzzz.com)

</div>
