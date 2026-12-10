const crypto = require("crypto");

const BASE = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
const PUBLIC_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLIC_KEY ||
  process.env.SUPABASE_KEY;
const SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

function configReady() {
  return Boolean(BASE && PUBLIC_KEY && SECRET_KEY);
}

function reply(res, status, data) {
  return res.status(status).json(data);
}

function noStore(res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

async function db(path, options = {}) {
  const response = await fetch(BASE + "/rest/v1/" + path, {
    ...options,
    headers: {
      apikey: SECRET_KEY,
      Authorization: "Bearer " + SECRET_KEY,
      ...(options.headers || {})
    }
  });

  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const error = new Error(
      data && data.message ? data.message : "Erro na base de dados."
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

async function requireManager(req) {
  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    const error = new Error("Sessão administrativa necessária.");
    error.status = 401;
    throw error;
  }

  const token = match[1];

  const userResponse = await fetch(BASE + "/auth/v1/user", {
    headers: {
      apikey: PUBLIC_KEY,
      Authorization: "Bearer " + token
    }
  });

  if (!userResponse.ok) {
    const error = new Error("Sessão inválida ou expirada.");
    error.status = 401;
    throw error;
  }

  const user = await userResponse.json();

  if (!user || !user.id) {
    const error = new Error("Utilizador inválido.");
    error.status = 401;
    throw error;
  }

  const profiles = await db(
    "admin_users?select=role,active&user_id=eq." +
    encodeURIComponent(user.id) +
    "&limit=1"
  );

  const profile = Array.isArray(profiles) ? profiles[0] : null;

  if (!profile || profile.active !== true || profile.role !== "manager") {
    const error = new Error("Apenas o Gestor pode executar esta operação.");
    error.status = 403;
    throw error;
  }

  return user;
}

function getLocalParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Maputo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23"
  }).formatToParts(date);

  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }

  const weekdays = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3,
    Thu: 4, Fri: 5, Sat: 6
  };

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
    weekday: weekdays[values.weekday]
  };
}

function timeToMinutes(value) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})/);
  if (!match) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function promotionState(settings, now = new Date()) {
  const local = getLocalParts(now);
  const currentMinutes = local.hour * 60 + local.minute;
  const start = timeToMinutes(settings.start_time);
  const end = timeToMinutes(settings.end_time);
  const days = Array.isArray(settings.days_of_week)
    ? settings.days_of_week.map(Number)
    : [];

  const validWindow = start !== null && end !== null && start < end;
  const dayEnabled = days.includes(local.weekday);

  const active = Boolean(
    settings.enabled === true &&
    validWindow &&
    dayEnabled &&
    currentMinutes >= start &&
    currentMinutes < end
  );

  let endsAt = null;

  if (validWindow) {
    // Africa/Maputo utiliza UTC+02:00.
    const endDate = new Date(Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      Math.floor(end / 60) - 2,
      end % 60,
      0
    ));

    endsAt = endDate.toISOString();
  }

  return {
    active,
    percent: active ? Number(settings.discount_percent) : 0,
    message: String(settings.message || "Horário de promoção"),
    timezone: "Africa/Maputo",
    endsAt: active ? endsAt : null
  };
}

function hashIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "");
  const ip = forwarded.split(",")[0].trim() ||
    String(req.socket && req.socket.remoteAddress || "unknown");

  return crypto
    .createHmac("sha256", SECRET_KEY)
    .update(ip)
    .digest("hex");
}

function parseBody(req) {
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body || "{}");
    } catch {
      return {};
    }
  }
  return req.body && typeof req.body === "object" ? req.body : {};
}

module.exports = {
  BASE,
  PUBLIC_KEY,
  SECRET_KEY,
  configReady,
  reply,
  noStore,
  db,
  requireManager,
  promotionState,
  hashIp,
  parseBody
};
