const crypto = require("crypto");
const SUPABASE_URL = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_ANON_KEY;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

function reply(res, status, data) {
  return res.status(status).json(data);
}

function validSlug(value) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function validImageUrl(value) {
  if (value === null || value === "") return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

async function supabaseRequest(path, options = {}) {
  const response = await fetch(
    SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + path,
    {
      ...options,
      headers: {
        apikey: SECRET_KEY,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }

  if (!response.ok) {
    const error = new Error(
      data && data.message
        ? data.message
        : "Não foi possível executar a operação no catálogo."
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return reply(res, 405, { error: "Método não permitido." });
  }

  if (!SUPABASE_URL || !PUBLIC_KEY || !SECRET_KEY) {
    return reply(res, 500, {
      error: "Configuração do servidor incompleta."
    });
  }

  const authorization = req.headers.authorization || "";
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);

  if (!tokenMatch) {
    return reply(res, 401, { error: "Sessão não fornecida." });
  }

  const baseUrl = SUPABASE_URL.replace(/\/$/, "");

  try {
    // Validar a sessão directamente no Supabase Auth.
    const authResponse = await fetch(baseUrl + "/auth/v1/user", {
      headers: {
        apikey: PUBLIC_KEY,
        Authorization: "Bearer " + tokenMatch[1]
      }
    });

    if (!authResponse.ok) {
      return reply(res, 401, {
        error: "Sessão inválida ou expirada."
      });
    }

    const user = await authResponse.json();

    if (!user || !user.id) {
      return reply(res, 401, { error: "Utilizador inválido." });
    }

    // Confirmar o papel real na tabela protegida.
    const profileUrl = new URL(baseUrl + "/rest/v1/admin_users");
    profileUrl.searchParams.set("select", "role,active");
    profileUrl.searchParams.set("user_id", "eq." + user.id);
    profileUrl.searchParams.set("limit", "1");

    const profileResponse = await fetch(profileUrl, {
      headers: { apikey: SECRET_KEY }
    });

    if (!profileResponse.ok) {
      return reply(res, 502, {
        error: "Não foi possível verificar as permissões."
      });
    }

    const profiles = await profileResponse.json();
    const profile = Array.isArray(profiles) ? profiles[0] : null;

    if (!profile || profile.active !== true) {
      return reply(res, 403, {
        error: "Conta administrativa inactiva ou não autorizada."
      });
    }

    // Esta API é exclusiva do gestor.
    if (profile.role !== "manager") {
      return reply(res, 403, {
        error: "Apenas o gestor pode administrar o catálogo."
      });
    }

    if (req.method === "GET") {
      const action = String(req.query.action || "products");

      if (action === "products") {
        const products = await supabaseRequest(
          "products?select=*&order=sort_order.asc,id.asc"
        );

        return reply(res, 200, {
          success: true,
          products: Array.isArray(products) ? products : []
        });
      }

      if (action === "categories") {
        const categories = await supabaseRequest(
          "categories?select=*&order=sort_order.asc"
        );

        return reply(res, 200, {
          success: true,
          categories: Array.isArray(categories) ? categories : []
        });
      }

      return reply(res, 400, { error: "Consulta desconhecida." });
    }

    const body =
      typeof req.body === "string"
        ? JSON.parse(req.body || "{}")
        : (req.body || {});

    const action = String(body.action || "");


    if (action === "create_upload") {
      const contentType = String(body.content_type || "").toLowerCase();
      const folder = String(body.folder || "products").trim();

      const extensions = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp"
      };

      if (!extensions[contentType]) {
        return reply(res, 400, {
          error: "Formato inválido. Utiliza JPEG, PNG ou WebP."
        });
      }

      if (!["products", "categories"].includes(folder)) {
        return reply(res, 400, {
          error: "Pasta de carregamento inválida."
        });
      }

      const filename =
        Date.now() + "-" +
        crypto.randomBytes(8).toString("hex") +
        "." + extensions[contentType];

      const filePath = folder + "/" + filename;
      const encodedPath = filePath
        .split("/")
        .map(encodeURIComponent)
        .join("/");

      const storageResponse = await fetch(
        baseUrl +
          "/storage/v1/object/upload/sign/alquimia-produtos/" +
          encodedPath,
        {
          method: "POST",
          headers: {
            apikey: SECRET_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({})
        }
      );

      const storageText = await storageResponse.text();
      let storageData = {};

      try {
        storageData = storageText ? JSON.parse(storageText) : {};
      } catch {
        storageData = {};
      }

      if (!storageResponse.ok || !storageData.url) {
        console.error("Storage upload URL error:", storageData);
        return reply(res, 502, {
          error: "Não foi possível preparar o carregamento da imagem."
        });
      }

      const signedUrl = new URL(
        baseUrl + "/storage/v1" + storageData.url
      );

      if (!signedUrl.searchParams.get("token")) {
        return reply(res, 502, {
          error: "O Supabase não devolveu um token de carregamento válido."
        });
      }

      const publicUrl =
        baseUrl +
        "/storage/v1/object/public/alquimia-produtos/" +
        encodedPath;

      return reply(res, 200, {
        success: true,
        path: filePath,
        upload_url: signedUrl.toString(),
        public_url: publicUrl,
        content_type: contentType
      });
    }

    if (action === "save_category") {
      const slug = String(body.slug || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const sortOrder = Number(body.sort_order ?? 0);
      const active = body.active !== false;
      const update = body.update === true;
      const hasImageUrl = Object.prototype.hasOwnProperty.call(body, "image_url");
      const imageUrl = hasImageUrl
        ? (body.image_url ? String(body.image_url).trim() : null)
        : undefined;

      if (hasImageUrl && !validImageUrl(imageUrl)) {
        return reply(res, 400, {
          error: "O endereço da imagem da categoria é inválido."
        });
      }

      if (!validSlug(slug) || !name || name.length > 80) {
        return reply(res, 400, {
          error: "Indica um identificador válido e um nome de categoria."
        });
      }

      if (!Number.isInteger(sortOrder) || sortOrder < 0) {
        return reply(res, 400, {
          error: "A ordem da categoria é inválida."
        });
      }

      const record = {
        slug,
        name,
        sort_order: sortOrder,
        active,
        updated_at: new Date().toISOString()
      };

      if (hasImageUrl) record.image_url = imageUrl;

      const result = update
        ? await supabaseRequest(
            "categories?slug=eq." + encodeURIComponent(slug),
            {
              method: "PATCH",
              headers: { Prefer: "return=representation" },
              body: JSON.stringify({
                name,
                sort_order: sortOrder,
                active,
                updated_at: record.updated_at,
                ...(hasImageUrl ? { image_url: imageUrl } : {})
              })
            }
          )
        : await supabaseRequest("categories", {
            method: "POST",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(record)
          });

      if (update && (!Array.isArray(result) || !result.length)) {
        return reply(res, 404, {
          error: "Categoria não encontrada."
        });
      }

      return reply(res, 200, {
        success: true,
        category: Array.isArray(result) ? result[0] : result
      });
    }

    if (action === "save_product") {
      const id = Number(body.id);
      const name = String(body.name || "").trim();
      const slug = String(body.slug || "").trim().toLowerCase();
      const categorySlug = String(body.category_slug || "").trim();
      const description = String(body.description || "").trim();
      const price = Number(body.price);
      const imageUrl = body.image_url
        ? String(body.image_url).trim()
        : null;
      const emoji = String(body.emoji || "🍽️").trim();
      const tags = Array.isArray(body.tags)
        ? body.tags.map(tag => String(tag).trim()).filter(Boolean)
        : [];
      const popular = body.popular === true;
      const available = body.available !== false;
      const promotionEligible = body.promotion_eligible === true;
      const sortOrder = Number(body.sort_order ?? 0);
      const update = body.update === true;

      if (
        !Number.isSafeInteger(id) ||
        id < 1 ||
        !name ||
        name.length > 120 ||
        !validSlug(slug) ||
        !validSlug(categorySlug) ||
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isInteger(sortOrder) ||
        sortOrder < 0 ||
        !validImageUrl(imageUrl) ||
        description.length > 2000 ||
        emoji.length > 20 ||
        tags.length > 20
      ) {
        return reply(res, 400, {
          error: "Verifica o identificador, nome, categoria, preço, imagem e restantes campos."
        });
      }

      const record = {
        id,
        slug,
        name,
        category_slug: categorySlug,
        description,
        price,
        image_url: imageUrl,
        emoji: emoji || "🍽️",
        tags,
        popular,
        available,
        promotion_eligible: promotionEligible,
        sort_order: sortOrder,
        updated_at: new Date().toISOString()
      };

      const result = update
        ? await supabaseRequest(
            "products?id=eq." + id,
            {
              method: "PATCH",
              headers: { Prefer: "return=representation" },
              body: JSON.stringify({
                slug,
                name,
                category_slug: categorySlug,
                description,
                price,
                image_url: imageUrl,
                emoji: record.emoji,
                tags,
                popular,
                available,
                promotion_eligible: promotionEligible,
                sort_order: sortOrder,
                updated_at: record.updated_at
              })
            }
          )
        : await supabaseRequest("products", {
            method: "POST",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(record)
          });

      if (update && (!Array.isArray(result) || !result.length)) {
        return reply(res, 404, {
          error: "Produto não encontrado."
        });
      }

      return reply(res, 200, {
        success: true,
        product: Array.isArray(result) ? result[0] : result
      });
    }

    if (action === "set_availability") {
      const id = Number(body.id);

      if (!Number.isSafeInteger(id) || id < 1 ||
          typeof body.available !== "boolean") {
        return reply(res, 400, {
          error: "Identificador ou disponibilidade inválidos."
        });
      }

      const result = await supabaseRequest(
        "products?id=eq." + id,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            available: body.available,
            updated_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(result) || !result.length) {
        return reply(res, 404, {
          error: "Produto não encontrado."
        });
      }

      return reply(res, 200, {
        success: true,
        product: result[0]
      });
    }

    return reply(res, 400, { error: "Operação desconhecida." });

  } catch (error) {
    const status = Number(error.status) || 500;

    return reply(res, status, {
      error: status >= 500
        ? "Erro ao processar a administração do catálogo."
        : error.message
    });
  }
};
