const crypto = require("crypto");

const SUPABASE_URL = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_ANON_KEY;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

function reply(res, status, data) {
  return res.status(status).json(data);
}

function sanitizeAdminPaymentSms(value) {
  return String(value || "")
    .replace(/\s*e\s+a\s+taxa\s+(?:foi|é)\s+de\s+\d+(?:[.,]\d{1,2})?\s*MT\.?/gi, "")
    .replace(/\bTaxa\s*:\s*\d+(?:[.,]\d{1,2})?\s*MT\.?/gi, "")
    .replace(/\b(?:o\s+)?(?:(?:teu|tua|seu|sua)\s+)?(?:novo\s+)?saldo(?:\s+(?:da\s+(?:tua|sua)\s+conta|M-Pesa))?\s+(?:e|é)\s+(?:de\s+)?\d+(?:[.,]\d{1,2})?\s*MT\.?/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function cleanPermissions(value) {
  const source = value && typeof value === "object" ? value : {};

  return {
    approve_payment: source.approve_payment === true,
    reject_payment: source.reject_payment === true,
    mark_delivered: source.mark_delivered === true,
    mark_picked_up: source.mark_picked_up === true,
    view_history: source.view_history === true
  };
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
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

  const headers = {
    apikey: SECRET_KEY,
    "Content-Type": "application/json"
  };

  async function restGet(table, params) {
    const url = new URL(baseUrl + "/rest/v1/" + table);

    Object.entries(params || {}).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    const response = await fetch(url, { headers });

    if (!response.ok) {
      throw new Error("Falha ao consultar " + table + ".");
    }

    return response.json();
  }

  async function restPatch(table, filters, values) {
    const url = new URL(baseUrl + "/rest/v1/" + table);

    Object.entries(filters).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        ...headers,
        Prefer: "return=representation"
      },
      body: JSON.stringify(values)
    });

    const data = await response.json().catch(() => []);

    if (!response.ok) {
      throw new Error(
        data.message || "Não foi possível actualizar o registo."
      );
    }

    return data;
  }

  async function restInsert(table, values) {
    const response = await fetch(
      baseUrl + "/rest/v1/" + table,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "return=representation"
        },
        body: JSON.stringify(values)
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error(
        data && data.message
          ? data.message
          : "Não foi possível guardar o registo."
      );
    }

    return data;
  }

  async function authAdmin(method, path, body) {
    const response = await fetch(
      baseUrl + "/auth/v1/admin/users/" + path,
      {
        method,
        headers: {
          apikey: SECRET_KEY,
          "Content-Type": "application/json"
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.message ||
        data.msg ||
        "Não foi possível actualizar a conta de acesso."
      );
    }

    return data;
  }

  try {
    const authResponse = await fetch(baseUrl + "/auth/v1/user", {
      headers: {
        apikey: PUBLIC_KEY,
        Authorization: "Bearer " + accessToken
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

    const profiles = await restGet("admin_users", {
      select: "user_id,role,active,display_name,login_email,permissions,deleted_at",
      user_id: "eq." + user.id,
      limit: "1"
    });

    const profile = Array.isArray(profiles) ? profiles[0] : null;

    if (
      !profile ||
      profile.active !== true ||
      profile.deleted_at ||
      !["manager", "sales"].includes(profile.role)
    ) {
      return reply(res, 403, {
        error: "Esta conta não tem autorização administrativa activa."
      });
    }

    const isManager = profile.role === "manager";
    const permissions = cleanPermissions(profile.permissions);

    function requireManager() {
      return isManager
        ? null
        : reply(res, 403, {
            error: "Esta operação está reservada ao gestor."
          });
    }

    function requirePermission(permission) {
      if (isManager || permissions[permission] === true) {
        return null;
      }

      return reply(res, 403, {
        error: "Não tem permissão para executar esta operação."
      });
    }

    if (req.method === "POST") {
      const body =
        typeof req.body === "string"
          ? JSON.parse(req.body || "{}")
          : (req.body || {});

      const action = String(body.action || "").trim();

      // REGISTAR FUNCIONÁRIO
      if (action === "CREATE_STAFF") {
        const denied = requireManager();
        if (denied) return denied;

        const name = String(body.display_name || "").trim();
        const password = String(body.password || "");

        if (name.length < 3 || name.length > 120 || /[%_*]/.test(name)) {
          return reply(res, 400, {
            error: "Introduza um nome completo válido."
          });
        }

        if (password.length < 8 || password.length > 128) {
          return reply(res, 400, {
            error: "A palavra-passe deve ter entre 8 e 128 caracteres."
          });
        }

        const staffPermissions = cleanPermissions(body.permissions);
        const internalEmail =
          "staff-" + crypto.randomUUID() + "@alquimia.invalid";

        const created = await authAdmin(
          "POST",
          "",
          {
            email: internalEmail,
            password,
            email_confirm: true,
            user_metadata: {
              display_name: name,
              account_type: "alquimia_staff"
            }
          }
        );

        if (!created.id) {
          return reply(res, 502, {
            error: "A conta de autenticação não devolveu um identificador."
          });
        }

        try {
          await restInsert("admin_users", {
            user_id: created.id,
            role: "sales",
            active: true,
            display_name: name,
            login_email: internalEmail,
            permissions: staffPermissions
          });
        } catch (insertError) {
          // Reverte a criação se o perfil não puder ser guardado.
          try {
            await authAdmin("DELETE", created.id, null);
          } catch (_) {}

          throw insertError;
        }

        return reply(res, 201, {
          success: true,
          message: "Funcionário registado com sucesso.",
          staff: {
            user_id: created.id,
            display_name: name,
            active: true,
            permissions: staffPermissions
          }
        });
      }

      // ALTERAR PERMISSÕES
      if (action === "UPDATE_STAFF") {
        const denied = requireManager();
        if (denied) return denied;

        const staffId = String(body.user_id || "");
        if (!isUuid(staffId) || staffId === user.id) {
          return reply(res, 400, {
            error: "Identificador do funcionário inválido."
          });
        }

        const updated = await restPatch(
          "admin_users",
          {
            user_id: "eq." + staffId,
            role: "eq.sales",
            deleted_at: "is.null"
          },
          {
            permissions: cleanPermissions(body.permissions)
          }
        );

        if (!updated.length) {
          return reply(res, 404, {
            error: "Funcionário não encontrado."
          });
        }

        return reply(res, 200, {
          success: true,
          message: "Permissões actualizadas."
        });
      }

      // ACTIVAR OU DESACTIVAR FUNCIONÁRIO
      if (action === "SET_STAFF_ACTIVE") {
        const denied = requireManager();
        if (denied) return denied;

        const staffId = String(body.user_id || "");
        const active = body.active === true;

        if (!isUuid(staffId) || staffId === user.id) {
          return reply(res, 400, {
            error: "Identificador do funcionário inválido."
          });
        }

        const updated = await restPatch(
          "admin_users",
          {
            user_id: "eq." + staffId,
            role: "eq.sales",
            deleted_at: "is.null"
          },
          { active }
        );

        if (!updated.length) {
          return reply(res, 404, {
            error: "Funcionário não encontrado."
          });
        }

        await authAdmin(
          "PUT",
          staffId,
          {
            ban_duration: active ? "none" : "876000h"
          }
        );

        return reply(res, 200, {
          success: true,
          message: active
            ? "Funcionário activado."
            : "Funcionário desactivado."
        });
      }

      // ELIMINAÇÃO LÓGICA: PRESERVA HISTÓRICO E IDENTIDADE
      if (action === "DELETE_STAFF") {
        const denied = requireManager();
        if (denied) return denied;

        const staffId = String(body.user_id || "");

        if (!isUuid(staffId) || staffId === user.id) {
          return reply(res, 400, {
            error: "Identificador do funcionário inválido."
          });
        }

        const updated = await restPatch(
          "admin_users",
          {
            user_id: "eq." + staffId,
            role: "eq.sales",
            deleted_at: "is.null"
          },
          {
            active: false,
            deleted_at: new Date().toISOString()
          }
        );

        if (!updated.length) {
          return reply(res, 404, {
            error: "Funcionário não encontrado."
          });
        }

        await authAdmin(
          "PUT",
          staffId,
          { ban_duration: "876000h" }
        );

        return reply(res, 200, {
          success: true,
          message: "Conta removida do acesso. O histórico foi preservado."
        });
      }

      // REPOR PALAVRA-PASSE
      if (action === "RESET_STAFF_PASSWORD") {
        const denied = requireManager();
        if (denied) return denied;

        const staffId = String(body.user_id || "");
        const newPassword = String(body.password || "");

        if (
          !isUuid(staffId) ||
          staffId === user.id ||
          newPassword.length < 8 ||
          newPassword.length > 128
        ) {
          return reply(res, 400, {
            error: "Dados inválidos. A nova palavra-passe deve ter pelo menos 8 caracteres."
          });
        }

        const staff = await restGet("admin_users", {
          select: "user_id,display_name,login_email",
          user_id: "eq." + staffId,
          role: "eq.sales",
          deleted_at: "is.null",
          limit: "1"
        });

        if (!staff.length) {
          return reply(res, 404, {
            error: "Funcionário não encontrado."
          });
        }

        await authAdmin(
          "PUT",
          staffId,
          { password: newPassword }
        );

        const normalizedIdentity = String(staff[0].display_name || "")
          .toLocaleLowerCase("pt-PT");

        const identityHash = crypto
          .createHmac("sha256", SECRET_KEY)
          .update(normalizedIdentity)
          .digest("hex");

        const unlockResponse = await fetch(
          baseUrl + "/rest/v1/rpc/admin_login_success",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              p_identity_hash: identityHash
            })
          }
        );

        if (!unlockResponse.ok) {
          return reply(res, 502, {
            error: "A palavra-passe foi actualizada, mas não foi possível limpar o bloqueio. Contacte o suporte técnico."
          });
        }

        const forwardedFor = String(
          req.headers["x-forwarded-for"] || ""
        );

        const ipAddress =
          forwardedFor.split(",")[0].trim() ||
          String(req.headers["x-real-ip"] || "").trim() ||
          null;

        await restInsert("admin_login_security_events", {
          attempted_identity_masked:
            String(staff[0].display_name || "").slice(0, 2) + "***",
          ip_address: ipAddress,
          user_agent: String(req.headers["user-agent"] || "").slice(0, 500),
          event_type: "PASSWORD_RESET",
          actor_user_id: user.id,
          actor_name: profile.display_name || user.email || "Gestor",
          details: {
            target_user_id: staffId,
            target_name: staff[0].display_name,
            reset_at: new Date().toISOString()
          }
        });

        return reply(res, 200, {
          success: true,
          message: "Palavra-passe actualizada e bloqueio removido."
        });
      }

      // CRIAR META COMERCIAL
      if (action === "SAVE_GOAL") {
        const denied = requireManager();
        if (denied) return denied;

        const label = String(body.label || "").trim();
        const startDate = String(body.start_date || "");
        const endDate = String(body.end_date || "");
        const amount = Number(body.target_amount);

        if (
          !label ||
          label.length > 100 ||
          !validDate(startDate) ||
          !validDate(endDate) ||
          endDate < startDate ||
          !Number.isFinite(amount) ||
          amount <= 0
        ) {
          return reply(res, 400, {
            error: "Verifique o nome, as datas e o valor da meta."
          });
        }

        const saved = await restInsert("sales_goals", {
          label,
          start_date: startDate,
          end_date: endDate,
          target_amount: amount,
          created_by: user.id
        });

        return reply(res, 201, {
          success: true,
          goal: Array.isArray(saved) ? saved[0] : saved
        });
      }

      // OPERAÇÕES SOBRE ENCOMENDAS
      const orderActions = {
        APPROVE_PAYMENT: "approve_payment",
        REJECT_PAYMENT: "reject_payment",
        MARK_DELIVERED: "mark_delivered",
        MARK_PICKED_UP: "mark_picked_up"
      };

      if (orderActions[action]) {
        const denied = requirePermission(orderActions[action]);
        if (denied) return denied;

        const orderId = String(body.order_id || "");
        const reason = String(body.reason || "").trim();

        if (!isUuid(orderId)) {
          return reply(res, 400, {
            error: "Identificador da encomenda inválido."
          });
        }

        if (action === "REJECT_PAYMENT" && !reason) {
          return reply(res, 400, {
            error: "O motivo da rejeição é obrigatório."
          });
        }

        const rpcResponse = await fetch(
          baseUrl + "/rest/v1/rpc/admin_process_order",
          {
            method: "POST",
            headers,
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
          return reply(res, 400, {
            error:
              rpcData && typeof rpcData.message === "string"
                ? rpcData.message
                : "Não foi possível executar a operação."
          });
        }

        return reply(res, 200, {
          success: true,
          result: rpcData
        });
      }

      return reply(res, 400, {
        error: "Acção desconhecida."
      });
    }

    const action = String(req.query.action || "me");

    if (action === "me") {
      return reply(res, 200, {
        success: true,
        user: {
          id: user.id,
          email: isManager ? user.email : null,
          display_name:
            profile.display_name ||
            (isManager ? "Gestor" : "Funcionário")
        },
        role: profile.role,
        permissions: isManager
          ? {
              approve_payment: true,
              reject_payment: true,
              mark_delivered: true,
              mark_picked_up: true,
              view_history: true
            }
          : permissions
      });
    }

    if (action === "orders") {
      const orders = await restGet("orders", {
        select: "id,order_code,customer_name,customer_phone,customer_area,fulfilment,payment_method,payment_contact,payment_sms,items,subtotal,delivery_fee,total,order_status,payment_status,created_at,updated_at,approved_at,approved_by,approved_by_name",
        order: "created_at.desc",
        limit: "100"
      });

      return reply(res, 200, {
        success: true,
        role: profile.role,
        permissions,
        orders: orders.map(order => ({
          ...order,
          payment_sms: sanitizeAdminPaymentSms(order.payment_sms)
        }))
      });
    }

    if (action === "history") {
      const denied = requirePermission("view_history");
      if (denied) return denied;

      const historyResponse = await fetch(
        baseUrl + "/rest/v1/rpc/admin_get_order_audit",
        {
          method: "POST",
          headers,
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
        history: Array.isArray(historyData) ? historyData : []
      });
    }

    if (action === "security_events") {
      const denied = requireManager();
      if (denied) return denied;

      const events = await restGet("admin_login_security_events", {
        select: "id,attempted_identity_masked,ip_address,user_agent,event_type,actor_user_id,actor_name,details,created_at",
        order: "created_at.desc",
        limit: "200"
      });

      return reply(res, 200, {
        success: true,
        events
      });
    }

    if (action === "staff") {
      const denied = requireManager();
      if (denied) return denied;

      const staff = await restGet("admin_users", {
        select: "user_id,display_name,active,permissions,created_at,deleted_at",
        role: "eq.sales",
        order: "created_at.desc",
        limit: "300"
      });

      return reply(res, 200, {
        success: true,
        staff
      });
    }

    if (action === "goals") {
      const denied = requireManager();
      if (denied) return denied;

      const goals = await restGet("sales_goals", {
        select: "id,label,start_date,end_date,target_amount,created_by,created_at",
        order: "start_date.desc",
        limit: "200"
      });

      return reply(res, 200, {
        success: true,
        goals
      });
    }

    if (action === "reports") {
      const denied = requireManager();
      if (denied) return denied;

      const startDate = String(req.query.start_date || "");
      const endDate = String(req.query.end_date || "");

      if (
        !validDate(startDate) ||
        !validDate(endDate) ||
        endDate < startDate
      ) {
        return reply(res, 400, {
          error: "Indique um intervalo de datas válido."
        });
      }

      const start = startDate + "T00:00:00";
      const end = endDate + "T23:59:59.999";

      const approvedOrders = await restGet("orders", {
        select: "id,order_code,total,items,approved_at,approved_by_name",
        payment_status: "eq.APPROVED",
        approved_at: "gte." + start,
        and: "(approved_at.lte." + end + ")",
        order: "approved_at.asc",
        limit: "5000"
      });

      let totalSales = 0;
      const products = {};

      for (const order of approvedOrders) {
        totalSales += Number(order.total || 0);

        const items = Array.isArray(order.items) ? order.items : [];

        for (const item of items) {
          const name = String(item.name || item.title || "Produto");
          const quantity = Number(item.quantity || item.qty || 0);

          if (!products[name]) {
            products[name] = {
              name,
              quantity: 0
            };
          }

          products[name].quantity += quantity;
        }
      }

      const goals = await restGet("sales_goals", {
        select: "id,label,start_date,end_date,target_amount",
        start_date: "lte." + endDate,
        end_date: "gte." + startDate,
        order: "start_date.asc",
        limit: "200"
      });

      return reply(res, 200, {
        success: true,
        start_date: startDate,
        end_date: endDate,
        total_sales: Number(totalSales.toFixed(2)),
        approved_orders: approvedOrders.length,
        top_products: Object.values(products).sort(
          (a, b) => b.quantity - a.quantity
        ),
        goals,
        orders: approvedOrders
      });
    }

    return reply(res, 400, {
      error: "Acção desconhecida."
    });

  } catch (error) {
    return reply(res, 500, {
      error: error.message || "Erro interno na área administrativa."
    });
  }
};
