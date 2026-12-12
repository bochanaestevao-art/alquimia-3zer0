const crypto = require("crypto");

const {
  BASE,
  configReady,
  reply,
  noStore,
  db,
  requireManager,
  parseBody
} = require("./_lib/engagement");

const IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

function validImageSignature(buffer, contentType) {
  if (contentType === "image/jpeg") {
    return buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff;
  }

  if (contentType === "image/png") {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
  }

  if (contentType === "image/webp") {
    return buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
  }

  return false;
}

async function storageDelete(path) {
  const safePath = String(path || "");

  if (!safePath.startsWith("feedback/") ||
      safePath.includes("..") ||
      safePath.includes("\\\\") ||
      safePath.length > 500) {
    throw new Error("Caminho da fotografia inválido.");
  }

  const response = await fetch(
    BASE + "/storage/v1/object/feedback-photos/" +
    safePath.split("/").map(encodeURIComponent).join("/"),
    {
      method: "DELETE",
      headers: {
        apikey: process.env.SUPABASE_SECRET_KEY ||
          process.env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: "Bearer " + (
          process.env.SUPABASE_SECRET_KEY ||
          process.env.SUPABASE_SERVICE_ROLE_KEY
        )
      }
    }
  );

  if (!response.ok && response.status !== 404) {
    throw new Error("Não foi possível remover a fotografia do Storage.");
  }
}

module.exports = async function handler(req, res) {
  noStore(res);

  if (!configReady()) {
    return reply(res, 500, { error: "Configuração do servidor incompleta." });
  }

  try {
    await requireManager(req);

    if (req.method === "GET") {
      const [settings, feedback, photos] = await Promise.all([
        db("promotion_settings?select=*&id=eq.1&limit=1"),
        db("customer_feedback?select=*&order=created_at.desc&limit=300"),
        db("feedback_photos?select=*&order=sort_order.asc,created_at.desc")
      ]);

      return reply(res, 200, {
        success: true,
        promotion: Array.isArray(settings) ? settings[0] : null,
        feedback: Array.isArray(feedback) ? feedback : [],
        photos: (Array.isArray(photos) ? photos : []).map(photo => ({
          ...photo,
          url: BASE + "/storage/v1/object/public/feedback-photos/" +
            String(photo.storage_path || "")
              .split("/")
              .map(encodeURIComponent)
              .join("/")
        }))
      });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return reply(res, 405, { error: "Método não permitido." });
    }

    const body = parseBody(req);
    const action = String(body.action || "");

    if (action === "save_promotion") {
      const percent = Number(body.discount_percent);
      const start = String(body.start_time || "");
      const end = String(body.end_time || "");
      const message = String(body.message || "").trim();
      const days = Array.isArray(body.days_of_week)
        ? [...new Set(body.days_of_week.map(Number))]
        : [];

      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        return reply(res, 400, { error: "Desconto inválido." });
      }

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) ||
          start >= end) {
        return reply(res, 400, { error: "Horário da promoção inválido." });
      }

      if (!days.length || days.some(day =>
        !Number.isInteger(day) || day < 0 || day > 6
      )) {
        return reply(res, 400, { error: "Selecciona pelo menos um dia válido." });
      }

      if (message.length < 2 || message.length > 160) {
        return reply(res, 400, { error: "Mensagem promocional inválida." });
      }

      const updated = await db("promotion_settings?on_conflict=id", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=representation"
        },
        body: JSON.stringify({
          id: 1,
          enabled: body.enabled === true,
          discount_percent: percent,
          start_time: start,
          end_time: end,
          days_of_week: days,
          message,
          timezone: "Africa/Maputo",
          updated_at: new Date().toISOString()
        })
      });

      return reply(res, 200, {
        success: true,
        promotion: Array.isArray(updated) ? updated[0] : null
      });
    }

    if (action === "moderate_feedback") {
      const id = String(body.id || "");
      const status = String(body.status || "");
      const published = body.published === true;

      if (!/^[0-9a-f-]{36}$/i.test(id) ||
          !["pending", "approved", "rejected"].includes(status)) {
        return reply(res, 400, { error: "Dados de moderação inválidos." });
      }

      if (published && status !== "approved") {
        return reply(res, 400, {
          error: "Só é possível publicar feedback aprovado."
        });
      }

      const updated = await db(
        "customer_feedback?id=eq." + encodeURIComponent(id),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            status,
            published: status === "approved" && published,
            moderated_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(updated) || !updated.length) {
        return reply(res, 404, { error: "Feedback não encontrado." });
      }

      return reply(res, 200, {
        success: true,
        feedback: updated[0]
      });
    }

    if (action === "delete_feedback") {
      const id = String(body.id || "");

      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return reply(res, 400, { error: "Identificador inválido." });
      }

      const feedbackRows = await db(
        "customer_feedback?select=id&id=eq." + encodeURIComponent(id)
      );

      if (!Array.isArray(feedbackRows) || !feedbackRows.length) {
        return reply(res, 404, { error: "Feedback não encontrado." });
      }

      const photos = await db(
        "feedback_photos?select=id,storage_path&feedback_id=eq." +
        encodeURIComponent(id)
      );

      const photoRows = Array.isArray(photos) ? photos : [];

      // Primeiro remove os ficheiros físicos. Se falhar, mantém os registos
      // para permitir repetir a operação sem perder referências.
      for (const photo of photoRows) {
        if (photo.storage_path) {
          await storageDelete(photo.storage_path);
        }
      }

      for (const photo of photoRows) {
        await db("feedback_photos?id=eq." +
          encodeURIComponent(photo.id), {
          method: "DELETE"
        });
      }

      await db("customer_feedback?id=eq." + encodeURIComponent(id), {
        method: "DELETE"
      });

      return reply(res, 200, {
        success: true,
        deleted_photos: photoRows.length
      });
    }

    if (action === "upload_photo") {
      const contentType = String(body.content_type || "").toLowerCase();
      const extension = IMAGE_TYPES[contentType];
      const base64 = String(body.file_base64 || "");
      const alt = String(body.alt_text || "Fotografia de feedback Alquimia 3Zero").trim();
      const feedbackId = body.feedback_id ? String(body.feedback_id) : null;
      const sortOrder = Number.isInteger(Number(body.sort_order))
        ? Number(body.sort_order)
        : 0;

      if (!extension) {
        return reply(res, 400, { error: "Formato inválido. Usa JPEG, PNG ou WebP." });
      }

      if (!base64 ||
          base64.length > 7 * 1024 * 1024 ||
          base64.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        return reply(res, 400, { error: "Ficheiro inválido ou demasiado grande." });
      }

      const buffer = Buffer.from(base64, "base64");

      if (!buffer.length ||
          buffer.length > 5 * 1024 * 1024 ||
          buffer.toString("base64") !== base64 ||
          !validImageSignature(buffer, contentType)) {
        return reply(res, 400, {
          error: "A fotografia não corresponde ao formato declarado ou excede 5 MB."
        });
      }

      if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
        return reply(res, 400, { error: "Ordem da fotografia inválida." });
      }

      if (feedbackId && !/^[0-9a-f-]{36}$/i.test(feedbackId)) {
        return reply(res, 400, { error: "Feedback associado inválido." });
      }

      const path = "feedback/" + crypto.randomUUID() + "." + extension;
      const secret = process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY;

      const upload = await fetch(
        BASE + "/storage/v1/object/feedback-photos/" +
        path.split("/").map(encodeURIComponent).join("/"),
        {
          method: "POST",
          headers: {
            apikey: secret,
            Authorization: "Bearer " + secret,
            "Content-Type": contentType,
            "x-upsert": "false"
          },
          body: buffer
        }
      );

      if (!upload.ok) {
        throw new Error("Não foi possível carregar a fotografia.");
      }

      try {
        const photoRows = await db("feedback_photos", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            feedback_id: feedbackId,
            storage_path: path,
            alt_text: alt.slice(0, 180),
            sort_order: sortOrder,
            active: body.active !== false
          })
        });

        return reply(res, 201, {
          success: true,
          photo: Array.isArray(photoRows) ? photoRows[0] : null
        });
      } catch (error) {
        await storageDelete(path).catch(() => {});
        throw error;
      }
    }

    if (action === "delete_photo") {
      const id = String(body.id || "");

      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return reply(res, 400, { error: "Identificador da fotografia inválido." });
      }

      const rows = await db(
        "feedback_photos?select=id,storage_path&id=eq." +
        encodeURIComponent(id)
      );

      const photo = Array.isArray(rows) ? rows[0] : null;

      if (!photo) {
        return reply(res, 404, { error: "Fotografia não encontrada." });
      }

      if (photo.storage_path) {
        await storageDelete(photo.storage_path);
      }

      await db("feedback_photos?id=eq." + encodeURIComponent(id), {
        method: "DELETE"
      });

      return reply(res, 200, { success: true });
    }

    if (action === "toggle_photo") {
      const id = String(body.id || "");

      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return reply(res, 400, { error: "Identificador inválido." });
      }

      const updated = await db(
        "feedback_photos?id=eq." + encodeURIComponent(id),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            active: body.active === true,
            updated_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(updated) || !updated.length) {
        return reply(res, 404, { error: "Fotografia não encontrada." });
      }

      return reply(res, 200, { success: true, photo: updated[0] });
    }

    return reply(res, 400, { error: "Operação desconhecida." });
  } catch (error) {
    console.error("Engagement admin:", error.message);
    return reply(res, error.status || 500, {
      error: error.status ? error.message : "Não foi possível concluir a operação."
    });
  }
};
