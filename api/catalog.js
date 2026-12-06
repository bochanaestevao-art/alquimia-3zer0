const SUPABASE_URL = process.env.SUPABASE_URL;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Método não permitido." });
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
    const [categoriesResponse, productsResponse] = await Promise.all([
      fetch(
        base + "/rest/v1/categories?select=slug,name,sort_order,image_url&active=eq.true&order=sort_order.asc",
        { headers }
      ),
      fetch(
        base + "/rest/v1/products?select=id,slug,name,category_slug,description,price,image_url,emoji,tags,popular,available,sort_order&available=eq.true&order=sort_order.asc,id.asc",
        { headers }
      )
    ]);

    if (!categoriesResponse.ok || !productsResponse.ok) {
      return res.status(502).json({
        error: "Não foi possível carregar o catálogo."
      });
    }

    const categories = await categoriesResponse.json();
    const rows = await productsResponse.json();

    const categoryNames = new Map(
      categories.map(category => [category.slug, category.name])
    );

    const products = rows
      .filter(product => categoryNames.has(product.category_slug))
      .map(product => ({
        id: product.id,
        slug: product.slug,
        name: product.name,
        category: categoryNames.get(product.category_slug),
        price: Number(product.price),
        desc: product.description || "",
        image_url: product.image_url || null,
        emoji: product.emoji || "🍽️",
        tag: Array.isArray(product.tags) ? (product.tags[0] || "") : "",
        tags: Array.isArray(product.tags) ? product.tags : [],
        popular: product.popular === true,
        available: product.available === true,
        sort_order: product.sort_order
      }));

    return res.status(200).json({
      categories,
      products
    });
  } catch (error) {
    return res.status(500).json({
      error: "Erro ao carregar o catálogo."
    });
  }
};
