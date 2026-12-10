const {
  configReady,
  reply,
  noStore,
  db,
  promotionState,
  hashIp,
  parseBody
} = require("./_lib/engagement");

module.exports = async function handler(req, res) {
  noStore(res);

  if (!configReady()) {
    return reply(res, 500, {
      error: "Configuração do servidor incompleta."
    });
  }

  try {
    if (req.method === "GET") {
      const settingsRows = await db(
        "promotion_settings?select=*&id=eq.1&limit=1"
      );

      const settings = Array.isArray(settingsRows)
        ? settingsRows[0]
        : null;

      const feedback = await db(
        "customer_feedback?select=id,customer_name,message,created_at&status=eq.approved&published=eq.true&order=created_at.desc&limit=30"
      );

      const photos = await db(
        "feedback_photos?select=id,feedback_id,storage_path,alt_text,sort_order&active=eq.true&order=sort_order.asc,created_at.desc&limit=40"
      );

      // Fotografias são independentes das mensagens.
      // Todas as fotografias activas podem ser apresentadas publicamente.
      const publicPhotos = (Array.isArray(photos) ? photos : [])
        .map(photo => ({
          id: photo.id,
          feedbackId: photo.feedback_id || null,
          alt: photo.alt_text,
          sortOrder: photo.sort_order,
          url: process.env.SUPABASE_URL.replace(/\/$/, "") +
            "/storage/v1/object/public/feedback-photos/" +
            String(photo.storage_path).split("/").map(encodeURIComponent).join("/")
        }));

      return reply(res, 200, {
        success: true,
        promotion: settings
          ? promotionState(settings)
          : { active: false, percent: 0, message: "Horário de promoção", endsAt: null },
        feedback: Array.isArray(feedback) ? feedback : [],
        photos: publicPhotos
      });
    }

    if (req.method === "POST") {
      const body = parseBody(req);
      const name = String(body.name || "").trim();
      const message = String(body.message || "").trim();

      if (name.length < 2 || name.length > 100) {
        return reply(res, 400, { error: "O nome deve ter entre 2 e 100 caracteres." });
      }

      if (message.length < 5 || message.length > 1000) {
        return reply(res, 400, { error: "A mensagem deve ter entre 5 e 1000 caracteres." });
      }

      const ipHash = hashIp(req);

      const recent = await db(
        "customer_feedback?select=id&ip_hash=eq." +
        encodeURIComponent(ipHash) +
        "&created_at=gte." +
        encodeURIComponent(new Date(Date.now() - 10 * 60 * 1000).toISOString()) +
        "&limit=3"
      );

      if (Array.isArray(recent) && recent.length >= 3) {
        return reply(res, 429, {
          error: "Aguarde alguns minutos antes de enviar outro feedback."
        });
      }

      await db("customer_feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          customer_name: name,
          message,
          status: "pending",
          published: false,
          ip_hash: ipHash
        })
      });

      return reply(res, 201, {
        success: true,
        message: "Feedback recebido. Será apresentado após aprovação do Gestor."
      });
    }

    res.setHeader("Allow", "GET, POST");
    return reply(res, 405, { error: "Método não permitido." });
  } catch (error) {
    console.error("Engagement API:", error.message);
    return reply(res, error.status || 500, {
      error: error.status ? error.message : "Não foi possível concluir o pedido."
    });
  }
};
