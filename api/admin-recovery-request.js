module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return res.status(500).json({ error: "Configuração de autenticação indisponível." });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();

  if (email !== "bochanaestevao@gmail.com") {
    return res.status(200).json({
      message: "Se a conta estiver registada, receberá as instruções de recuperação."
    });
  }

  const redirectTo = "https://alquimia-3zer0.vercel.app/admin-recovery.html";

  try {
    const response = await fetch(
      `${SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ email })
      }
    );

    if (!response.ok) {
      return res.status(400).json({
        error: "Não foi possível solicitar a recuperação. Tente novamente."
      });
    }

    return res.status(200).json({
      message: "Pedido enviado. Verifique a caixa de entrada do seu e-mail."
    });
  } catch (error) {
    return res.status(500).json({
      error: "Falha de comunicação. Tente novamente."
    });
  }
};
