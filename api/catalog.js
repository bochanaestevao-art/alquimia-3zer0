const SUPABASE_URL = process.env.SUPABASE_URL;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const { promotionState } = require("./_lib/engagement");

function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  if (!SUPABASE_URL || !SECRET_KEY) {
    return res.status(500).json({
      error: "Configuração do catálogo incompleta."
    });
  }

  const base = SUPABASE_URL.replace(/\/$/, "");

  const headers = {
    apikey: SECRET_KEY,
    Authorization: "Bearer " + SECRET_KEY
  };

  try {
    const [categoriesResponse, productsResponse, promotionResponse] =
      await Promise.all([
        fetch(
          base +
          "/rest/v1/categories?select=slug,name,sort_order,image_url&active=eq.true&order=sort_order.asc",
          { headers }
        ),

        fetch(
          base +
          "/rest/v1/products?select=id,slug,name,category_slug,description,price,image_url,emoji,tags,popular,available,promotion_eligible,sort_order&available=eq.true&order=sort_order.asc,id.asc",
          { headers }
        ),

        fetch(
          base +
          "/rest/v1/promotion_settings?select=enabled,discount_percent,start_time,end_time,days_of_week,message,timezone&id=eq.1&limit=1",
          { headers }
        )
      ]);

    if (
      !categoriesResponse.ok ||
      !productsResponse.ok ||
      !promotionResponse.ok
    ) {
      return res.status(502).json({
        error: "Não foi possível carregar o catálogo."
      });
    }

    const categories = await categoriesResponse.json();
    const rows = await productsResponse.json();
    const promotionRows = await promotionResponse.json();

    if (!Array.isArray(promotionRows) || !promotionRows[0]) {
      return res.status(502).json({
        error: "Configuração da promoção não encontrada."
      });
    }

    const promotion = promotionState(promotionRows[0]);

    const categoryNames = new Map(
      categories.map(category => [
        category.slug,
        category.name
      ])
    );

    const products = rows
      .filter(product =>
        categoryNames.has(product.category_slug)
      )
      .map(product => {
        const originalPrice = money(product.price);

        const discountPercent =
          promotion.active && product.promotion_eligible === true
            ? promotion.percent
            : 0;

        const effectivePrice = money(
          originalPrice * (1 - discountPercent / 100)
        );

        return {
          id: product.id,
          slug: product.slug,
          name: product.name,
          category: categoryNames.get(product.category_slug),

          price: effectivePrice,
          original_price: originalPrice,
          discount_percent: discountPercent,
          discount_amount: money(
            originalPrice - effectivePrice
          ),

          desc: product.description || "",
          image_url: product.image_url || null,
          emoji: product.emoji || "🍽️",
          tag: Array.isArray(product.tags)
            ? (product.tags[0] || "")
            : "",
          tags: Array.isArray(product.tags)
            ? product.tags
            : [],
          popular: product.popular === true,
          available: product.available === true,
          promotion_eligible: product.promotion_eligible === true,
          sort_order: product.sort_order
        };
      });

    return res.status(200).json({
      categories,
      products,
      promotion
    });

  } catch (error) {
    console.error("Erro no catálogo:", error.message);

    return res.status(500).json({
      error: "Erro ao carregar o catálogo."
    });
  }
};
