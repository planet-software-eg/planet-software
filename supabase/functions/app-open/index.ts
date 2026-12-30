// app-open — سجل فتح التطبيق (جهاز، وقت، IP)
// التطبيق بينده الـ function دي مرة كل فتحة، والـ function بتقرا الـ IP الحقيقي
// من هيدرات الطلب (مش من حاجة المتصفح بيقولها) وتحفظها في جدول app_opens.
// ولما المدير يطلب القايمة، بتتأكد من جلسته الأول (نفس طريقة push-notify).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const PLANET_API = Deno.env.get("PLANET_API") ??
  "https://eblppqduhyotozadgewv.supabase.co/functions/v1/planet-storage";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function cut(v: unknown, n: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, n) : null;
}

/** الـ IP الحقيقي للزائر: من هيدرات البروكسي بتاعة Supabase */
function clientIp(req: Request): string {
  const h = req.headers;
  const cf = h.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const real = h.get("x-real-ip");
  if (real) return real.trim();
  const fwd = h.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0].trim();
    if (first) return first;
  }
  return "";
}

async function appSession(token: string) {
  if (!token) return null;
  try {
    const res = await fetch(`${PLANET_API}/auth/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, expectedRole: "manager" }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.valid !== true) return null;
    if (data.role && data.role !== "manager") return null;
    return data;
  } catch {
    return null;
  }
}

/** جلسة عميل/مدير من غير ما نطلب دور معيّن — عشان نعرف مين فتح التطبيق */
async function anySession(token: string) {
  if (!token) return null;
  try {
    const res = await fetch(`${PLANET_API}/auth/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.valid === true ? data : null;
  } catch {
    return null;
  }
}

async function insertOpen(row: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/app_opens`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`insert app_opens: HTTP ${res.status} ${await res.text()}`);
}

async function selectOpens(limit: number) {
  const url = `${SUPABASE_URL}/rest/v1/app_opens` +
    `?select=id,opened_at,ip,country,platform,screen,language,timezone,device_id,device_label,role,username,page,user_agent` +
    `&order=opened_at.desc&limit=${limit}`;
  const res = await fetch(url, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`select app_opens: HTTP ${res.status} ${await res.text()}`);
  return await res.json() as Array<Record<string, unknown>>;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const action = String(body.action ?? "open");
  const token = String(body.token ?? "");

  // 1) قايمة الفتحات — للمدير بس
  if (action === "list") {
    const session = await appSession(token);
    if (!session) return json({ error: "unauthorized" }, 401);
    const limit = Math.min(Math.max(Number(body.limit ?? 200) || 200, 1), 500);
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = await selectOpens(500);
    } catch (e) {
      return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
    }
    const opens = rows.slice(0, limit).map((r) => ({
      id: r.id,
      opened_at: r.opened_at,
      ip: r.ip,
      country: r.country,
      platform: r.platform,
      screen: r.screen,
      language: r.language,
      timezone: r.timezone,
      device_id: r.device_id,
      device_label: r.device_label,
      role: r.role,
      username: r.username,
      page: r.page,
      user_agent: r.user_agent,
    }));
    const devices = new Map<string, {
      device_id: string;
      device_label: string;
      count: number;
      first_at: string;
      last_at: string;
      last_ip: string;
      roles: Set<string>;
    }>();
    for (const r of rows) {
      const key = String(r.device_id ?? r.user_agent ?? "unknown");
      const at = String(r.opened_at ?? "");
      const cur = devices.get(key);
      if (!cur) {
        devices.set(key, {
          device_id: key,
          device_label: String(r.device_label ?? "جهاز غير معروف"),
          count: 1,
          first_at: at,
          last_at: at,
          last_ip: String(r.ip ?? ""),
          roles: new Set([String(r.role ?? "")]),
        });
      } else {
        cur.count++;
        if (at > cur.last_at) cur.last_at = at;
        if (at < cur.first_at) cur.first_at = at;
        cur.roles.add(String(r.role ?? ""));
      }
    }
    return json({
      ok: true,
      total: rows.length,
      opens,
      devices: Array.from(devices.values())
        .map((d) => ({
          device_id: d.device_id,
          device_label: d.device_label,
          count: d.count,
          first_at: d.first_at,
          last_at: d.last_at,
          last_ip: d.last_ip,
          roles: Array.from(d.roles).filter(Boolean),
        }))
        .sort((a, b) => b.count - a.count),
    });
  }

  // 2) تسجيل فتحة جديدة
  const session = token ? await anySession(token) : null;
  const row = {
    ip: clientIp(req) || null,
    country: cut(req.headers.get("cf-ipcountry"), 8),
    user_agent: cut(req.headers.get("user-agent"), 400),
    platform: cut(body.platform, 80),
    screen: cut(body.screen, 24),
    language: cut(body.language, 24),
    timezone: cut(body.tz, 60),
    device_id: cut(body.device_id, 80),
    device_label: cut(body.device_label, 120),
    role: cut(session?.role ?? "guest", 20),
    username: cut(session?.user ?? session?.clientName ?? null, 120),
    page: cut(body.page, 200),
  };
  try {
    await insertOpen(row);
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
  return json({ ok: true, ip: row.ip, role: row.role });
});
