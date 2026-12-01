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
      error: "Configuração de recuperação incompleta."
    });
  }

  const token = String(req.body?.access_token || "");
  const password = String(req.body?.password || "");

  if (!token || !password || token.length > 5000) {
    return res.status(400).json({
      error: "Link de recuperação inválido ou incompleto."
    });
  }

  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({
      error: "A palavra-passe deve ter entre 8 e 128 caracteres."
    });
  }

  try {
    const response = await fetch(
      SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/user",
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          apikey: PUBLIC_KEY,
          Authorization: "Bearer " + token
        },
        body: JSON.stringify({ password })
      }
    );

    if (!response.ok) {
      return res.status(400).json({
        error: "O link expirou ou já foi utilizado. Solicite um novo e-mail de recuperação."
      });
    }

    return res.status(200).json({
      success: true,
      message: "Palavra-passe actualizada com sucesso."
    });
  } catch (error) {
    return res.status(500).json({
      error: "Não foi possível concluir a recuperação."
    });
  }
};
