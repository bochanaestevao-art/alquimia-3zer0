module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_ANON_KEY;

  if (!url || !key) {
    return res.status(500).json({
      error: "Configuração SUPABASE_URL ou SUPABASE_ANON_KEY em falta na Vercel."
    });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();

  if (email !== "bochanaestevao@gmail.com") {
    return res.status(200).json({
      message: "Se a conta estiver registada, receberá as instruções."
    });
  }

  const redirectTo =
    "https://alquimia-3zer0.vercel.app/admin-recovery.html";

  try {
    const response = await fetch(
      `${url}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": key
        },
        body: JSON.stringify({ email })
      }
    );

    if (!response.ok) {
      let detail = "Erro não identificado no serviço de autenticação.";

      try {
        const data = await response.json();
        detail = data.msg || data.message ||
          data.error_description || data.error || detail;
      } catch (_) {}

      console.error("SUPABASE RECOVERY ERROR:", response.status, detail);

      return res.status(502).json({
        error: "O Supabase recusou o pedido.",
        status: response.status,
        detail: String(detail).slice(0, 300)
      });
    }

    return res.status(200).json({
      message: "Pedido enviado. Verifique a caixa de entrada e o Spam."
    });
  } catch (error) {
    console.error("RECOVERY CONNECTION ERROR:", error.message);

    return res.status(500).json({
      error: "Falha de comunicação com o serviço de autenticação."
    });
  }
};
