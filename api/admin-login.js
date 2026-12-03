const crypto = require("crypto");

const SUPABASE_URL = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_ANON_KEY;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

function maskIdentity(value) {
  const text = String(value || "").trim();

  if (text.includes("@")) {
    const parts = text.split("@");
    const name = parts[0] || "";
    return name.slice(0, 2) + "***@" + (parts[1] || "");
  }

  return text.slice(0, 2) + "***";
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  if (!SUPABASE_URL || !PUBLIC_KEY || !SECRET_KEY) {
    return res.status(500).json({
      error: "Configuração de autenticação incompleta."
    });
  }

  const identity = String(
    req.body?.full_name || req.body?.email || ""
  ).trim();

  const password = String(req.body?.password || "");

  if (
    !identity ||
    identity.length > 120 ||
    !password ||
    password.length > 1024
  ) {
    return res.status(400).json({
      error: "Introduza o nome completo ou e-mail e a palavra-passe."
    });
  }

  const baseUrl = SUPABASE_URL.replace(/\/$/, "");
  const normalizedIdentity = identity.toLocaleLowerCase("pt-PT");

  const identityHash = crypto
    .createHmac("sha256", SECRET_KEY)
    .update(normalizedIdentity)
    .digest("hex");

  const forwardedFor = String(
    req.headers["x-forwarded-for"] || ""
  );

  const ipAddress =
    forwardedFor.split(",")[0].trim() ||
    String(req.headers["x-real-ip"] || "").trim() ||
    null;

  const userAgent = String(
    req.headers["user-agent"] || ""
  ).slice(0, 500);

  async function rpc(name, body) {
    const response = await fetch(
      baseUrl + "/rest/v1/rpc/" + name,
      {
        method: "POST",
        headers: {
          apikey: SECRET_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error("Falha na verificação de segurança.");
    }

    return data;
  }

  async function logEvent(eventType) {
    try {
      await fetch(
        baseUrl + "/rest/v1/admin_login_security_events",
        {
          method: "POST",
          headers: {
            apikey: SECRET_KEY,
            "Content-Type": "application/json",
            Prefer: "return=minimal"
          },
          body: JSON.stringify({
            attempted_identity_masked: maskIdentity(identity),
            ip_address: ipAddress,
            user_agent: userAgent,
            event_type: eventType
          })
        }
      );
    } catch (_) {
      // O registo complementar não expõe dados sensíveis.
    }
  }

  try {
    // 1. VERIFICAR BLOQUEIO ANTES DE TENTAR AUTENTICAR
    const security = await rpc("admin_login_check", {
      p_identity_hash: identityHash
    });

    const securityStatus = Array.isArray(security)
      ? security[0]
      : security;

    if (securityStatus && securityStatus.is_locked === true) {
      await rpc("admin_login_renew_lock", {
        p_identity_hash: identityHash
      });

      await logEvent("LOCKED_ATTEMPT");

      return res.status(429).json({
        error: "Acesso temporariamente bloqueado. Tente novamente mais tarde ou contacte o gestor.",
        retry_after_seconds: Number(
          securityStatus.retry_after_seconds || 900
        )
      });
    }

    let email = identity;

    // 2. FUNCIONÁRIO: PROCURAR PELO NOME COMPLETO
    if (!identity.includes("@")) {
      if (
        identity.length < 3 ||
        /[%_*]/.test(identity)
      ) {
        const failure = await rpc("admin_login_failure", {
          p_identity_hash: identityHash
        });

        await logEvent("FAILED_LOGIN");

        const result = Array.isArray(failure)
          ? failure[0]
          : failure;

        if (result && Number(result.failed_attempts) >= 5) {
          await logEvent("ACCOUNT_LOCKED");
          return res.status(429).json({
            error: "Acesso temporariamente bloqueado. Contacte o gestor.",
            retry_after_seconds: 900
          });
        }

        return res.status(401).json({
          error: "Credenciais incorrectas."
        });
      }

      const profileUrl = new URL(
        baseUrl + "/rest/v1/admin_users"
      );

      profileUrl.searchParams.set(
        "select",
        "display_name,login_email,role,active,deleted_at"
      );
      profileUrl.searchParams.set(
        "display_name",
        "ilike." + identity
      );
      profileUrl.searchParams.set("role", "eq.sales");
      profileUrl.searchParams.set("active", "eq.true");
      profileUrl.searchParams.set("deleted_at", "is.null");
      profileUrl.searchParams.set("limit", "2");

      const profileResponse = await fetch(profileUrl, {
        headers: {
          apikey: SECRET_KEY
        }
      });

      if (!profileResponse.ok) {
        return res.status(502).json({
          error: "Não foi possível verificar a conta."
        });
      }

      const profiles = await profileResponse.json();

      if (
        !Array.isArray(profiles) ||
        profiles.length !== 1 ||
        !profiles[0].login_email
      ) {
        const failure = await rpc("admin_login_failure", {
          p_identity_hash: identityHash
        });

        await logEvent("FAILED_LOGIN");

        const result = Array.isArray(failure)
          ? failure[0]
          : failure;

        if (result && Number(result.failed_attempts) >= 5) {
          await logEvent("ACCOUNT_LOCKED");
          return res.status(429).json({
            error: "Acesso temporariamente bloqueado. Contacte o gestor.",
            retry_after_seconds: 900
          });
        }

        return res.status(401).json({
          error: "Credenciais incorrectas. Verifique os dados de acesso."
        });
      }

      email = profiles[0].login_email;
    }

    // 3. AUTENTICAR NO SUPABASE
    const authResponse = await fetch(
      baseUrl + "/auth/v1/token?grant_type=password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: PUBLIC_KEY
        },
        body: JSON.stringify({
          email,
          password
        })
      }
    );

    const result = await authResponse.json().catch(() => ({}));

    if (!authResponse.ok || !result.access_token) {
      const failure = await rpc("admin_login_failure", {
        p_identity_hash: identityHash
      });

      await logEvent("FAILED_LOGIN");

      const failureData = Array.isArray(failure)
        ? failure[0]
        : failure;

      if (
        failureData &&
        Number(failureData.failed_attempts) >= 5
      ) {
        await logEvent("ACCOUNT_LOCKED");

        return res.status(429).json({
          error: "Acesso temporariamente bloqueado. Contacte o gestor.",
          retry_after_seconds: 900
        });
      }

      return res.status(401).json({
        error: "Credenciais incorrectas. Verifique os dados de acesso."
      });
    }

    // 4. LOGIN CORRECTO: LIMPAR TENTATIVAS ANTERIORES
    await rpc("admin_login_success", {
      p_identity_hash: identityHash
    });

    await logEvent("SUCCESSFUL_LOGIN");

    return res.status(200).json({
      success: true,
      access_token: result.access_token,
      expires_in: result.expires_in,
      token_type: result.token_type
    });

  } catch (error) {
    return res.status(503).json({
      error: "Não foi possível verificar a segurança do acesso. Tente novamente."
    });
  }
};
