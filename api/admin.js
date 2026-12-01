const SUPABASE_URL = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_ANON_KEY;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

function reply(res, status, data) {
  return res.status(status).json(data);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return reply(res, 405, { error: "Método não permitido." });
  }

  if (!SUPABASE_URL || !PUBLIC_KEY || !SECRET_KEY) {
    return reply(res, 500, {
      error: "Configuração administrativa incompleta no servidor."
    });
  }

  const authorization = req.headers.authorization || "";
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);

  if (!tokenMatch) {
    return reply(res, 401, { error: "Sessão não fornecida." });
  }

  const accessToken = tokenMatch[1];
  const baseUrl = SUPABASE_URL.replace(/\/$/, "");

  try {
    const authResponse = await fetch(baseUrl + "/auth/v1/user", {
      headers: {
        apikey: PUBLIC_KEY,
        Authorization: "Bearer " + accessToken
      }
    });

    if (!authResponse.ok) {
      return reply(res, 401, { error: "Sessão inválida ou expirada." });
    }

    const user = await authResponse.json();

    if (!user || !user.id) {
      return reply(res, 401, { error: "Utilizador inválido." });
    }

    const profileUrl = new URL(baseUrl + "/rest/v1/admin_users");
    profileUrl.searchParams.set("select", "role,active");
    profileUrl.searchParams.set("user_id", "eq." + user.id);
    profileUrl.searchParams.set("limit", "1");

    const profileResponse = await fetch(profileUrl, {
      headers: {
        apikey: SECRET_KEY
      }
    });

    if (!profileResponse.ok) {
      return reply(res, 502, {
        error: "Não foi possível verificar as permissões."
      });
    }

    const profiles = await profileResponse.json();
    const profile = Array.isArray(profiles) ? profiles[0] : null;

    if (
      !profile ||
      profile.active !== true ||
      !["manager", "sales"].includes(profile.role)
    ) {
      return reply(res, 403, {
        error: "Esta conta não tem autorização administrativa activa."
      });
    }

    if (req.method === "POST") {
      const body =
        typeof req.body === "string"
          ? JSON.parse(req.body || "{}")
          : (req.body || {});

      const orderId = String(body.order_id || "").trim();
      const action = String(body.action || "").trim();
      const reason = String(body.reason || "").trim();

      const allowedActions = [
        "APPROVE_PAYMENT",
        "REJECT_PAYMENT",
        "MARK_DELIVERED",
        "MARK_PICKED_UP"
      ];

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
        return reply(res, 400, { error: "Identificador da encomenda inválido." });
      }

      if (!allowedActions.includes(action)) {
        return reply(res, 400, { error: "Operação desconhecida." });
      }

      if (action === "REJECT_PAYMENT" && !reason) {
        return reply(res, 400, { error: "O motivo da rejeição é obrigatório." });
      }

      const rpcResponse = await fetch(
        baseUrl + "/rest/v1/rpc/admin_process_order",
        {
          method: "POST",
          headers: {
            apikey: SECRET_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            p_order_id: orderId,
            p_actor_user_id: user.id,
            p_action: action,
            p_reason: reason || null
          })
        }
      );

      const rpcData = await rpcResponse.json().catch(() => null);

      if (!rpcResponse.ok) {
        const message =
          rpcData && typeof rpcData.message === "string"
            ? rpcData.message
            : "Não foi possível executar a operação.";

        return reply(res, 400, { error: message });
      }

      return reply(res, 200, {
        success: true,
        result: rpcData
      });
    }

    const action = String(req.query.action || "me");

    if (action === "me") {
      return reply(res, 200, {
        success: true,
        user: {
          id: user.id,
          email: user.email
        },
        role: profile.role
      });
    }

    if (action === "orders") {
      const ordersUrl = new URL(baseUrl + "/rest/v1/orders");
      ordersUrl.searchParams.set(
        "select",
        "id,order_code,customer_name,customer_phone,customer_area,fulfilment,payment_method,payment_contact,payment_sms,items,subtotal,delivery_fee,total,order_status,payment_status,created_at,updated_at"
      );
      ordersUrl.searchParams.set("order", "created_at.desc");
      ordersUrl.searchParams.set("limit", "100");

      const ordersResponse = await fetch(ordersUrl, {
        headers: {
          apikey: SECRET_KEY
        }
      });

      if (!ordersResponse.ok) {
        return reply(res, 502, {
          error: "Não foi possível carregar as encomendas."
        });
      }

      const orders = await ordersResponse.json();

      return reply(res, 200, {
        success: true,
        role: profile.role,
        orders
      });
    }


    if (action === "history") {
      const historyResponse = await fetch(
        baseUrl + "/rest/v1/rpc/admin_get_order_audit",
        {
          method: "POST",
          headers: {
            apikey: SECRET_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ p_limit: 200 })
        }
      );

      const historyData = await historyResponse.json().catch(() => null);

      if (!historyResponse.ok) {
        return reply(res, 502, {
          error: "Não foi possível carregar o histórico de operações."
        });
      }

      return reply(res, 200, {
        success: true,
        role: profile.role,
        history: Array.isArray(historyData) ? historyData : []
      });
    }

    return reply(res, 400, { error: "Acção desconhecida." });

  } catch (error) {
    if (req.method === "POST") {
      return reply(res, 400, {
        error: error.message || "Não foi possível processar a operação."
      });
    }

    return reply(res, 500, {
      error: "Erro interno na área administrativa."
    });
  }
};
