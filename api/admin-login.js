const SUPABASE_URL = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_ANON_KEY;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  if (!SUPABASE_URL || !PUBLIC_KEY) {
    return res.status(500).json({
      error: "Configuração de autenticação incompleta."
    });
  }

  const email = String(req.body?.email || "").trim();
  const password = String(req.body?.password || "");

  if (!email || !password || password.length > 1024) {
    return res.status(400).json({
      error: "Introduza o e-mail e a palavra-passe."
    });
  }

  try {
    const response = await fetch(
      SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/token?grant_type=password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: PUBLIC_KEY
        },
        body: JSON.stringify({ email, password })
      }
    );

    const result = await response.json();

    if (!response.ok || !result.access_token) {
      return res.status(401).json({
        error: "Credenciais inválidas. Verifique o e-mail e a palavra-passe."
      });
    }

    return res.status(200).json({
      success: true,
      access_token: result.access_token,
      expires_in: result.expires_in
    });
  } catch (error) {
    return res.status(500).json({
      error: "Não foi possível contactar o serviço de autenticação."
    });
  }
};
