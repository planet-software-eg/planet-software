// push-notify — إشعارات الموبايل (Web Push) لتطبيق Planet Software
// بيتنادى من trigger على public.planet_software_storage (عن طريق pg_net) لما طلب/دفعة/حساب عميل يتغيّر،
// وكمان بيستقبل تسجيل الأجهزة من التطبيق نفسه.
import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:medoellithy@icloud.com";
const HOOK_SECRET = Deno.env.get("PUSH_WEBHOOK_SECRET") ?? "";
const PLANET_API = Deno.env.get("PLANET_API") ?? "https://eblppqduhyotozadgewv.supabase.co/functions/v1/planet-storage";

if (VAPID_PUBLIC && VAPID_PRIVATE) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
}

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

const ORDER_STATUS: Record<string, string> = {
  new: "جديد",
  progress: "قيد التنفيذ",
  done: "مكتمل",
};
const PAY_STATUS: Record<string, string> = {
  requested: "طلب جديد",
  qr_sent: "تم إرسال رابط الدفع",
  transferred: "العميل حوّل المبلغ",
  received: "تم استلام المبلغ",
  cancelled: "ملغي",
};

type Change = { title: string; body: string; tag: string };

type AnyRecord = Record<string, unknown>;

function parseList(v: unknown): AnyRecord[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v as AnyRecord[];
  try {
    const parsed = JSON.parse(String(v));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseObject(v: unknown): Record<string, AnyRecord> {
  if (v == null) return {};
  if (typeof v === "object" && !Array.isArray(v)) return v as Record<string, AnyRecord>;
  try {
    const parsed = JSON.parse(String(v));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function money(v: unknown): string {
  const n = Number(v ?? 0);
  if (!isFinite(n) || n === 0) return "";
  return `${n} ج`;
}

/** الفرق بين النسخة القديمة والجديدة من بيانات التطبيق → قائمة إشعارات */
function diff(key: string, oldValue: unknown, newValue: unknown): Change[] {
  const out: Change[] = [];

  if (key === "pm_orders") {
    const before = new Map<string, AnyRecord>();
    for (const o of parseList(oldValue)) before.set(String(o.id), o);
    for (const o of parseList(newValue)) {
      const id = String(o.id);
      const prev = before.get(id);
      const client = String(o.client ?? "").trim() || "عميل";
      const service = String(o.service ?? "").trim();
      if (!prev) {
        const price = money(o.price);
        out.push({
          title: "طلب خدمة جديد",
          body: `${client} — ${service || "خدمة"}${price ? ` (${price})` : ""}`,
          tag: `planet-order-${id}`,
        });
      } else if (prev.status !== o.status) {
        out.push({
          title: `تحديث طلب ${client}`,
          body: `${service || "الخدمة"}: ${ORDER_STATUS[String(o.status)] ?? String(o.status ?? "")}`,
          tag: `planet-order-${id}`,
        });
      }
    }
    return out;
  }

  if (key === "pm_payment_requests") {
    const before = new Map<string, AnyRecord>();
    for (const r of parseList(oldValue)) before.set(String(r.id), r);
    for (const r of parseList(newValue)) {
      const id = String(r.id);
      const prev = before.get(id);
      const client = String(r.client ?? "").trim() || "عميل";
      const amount = money(r.amount);
      if (!prev) {
        out.push({
          title: "طلب دفع جديد",
          body: `${client}${amount ? ` — ${amount}` : ""}${r.note ? ` — ${String(r.note).slice(0, 60)}` : ""}`,
          tag: `planet-pay-${id}`,
        });
      } else if (prev.status !== r.status) {
        out.push({
          title: `طلب دفع ${client}`,
          body: `${amount ? `${amount} — ` : ""}${PAY_STATUS[String(r.status)] ?? String(r.status ?? "")}`,
          tag: `planet-pay-${id}`,
        });
      }
    }
    return out;
  }

  if (key === "pm_client_accounts") {
    const before = parseObject(oldValue);
    const after = parseObject(newValue);
    for (const user of Object.keys(after)) {
      if (before[user]) continue;
      const acc = after[user] ?? {};
      const name = String(acc.clientName ?? "").trim() || user;
      out.push({
        title: "عميل جديد سجّل",
        body: name,
        tag: `planet-client-${user}`,
      });
    }
    return out;
  }

  return out;
}

async function listSubscriptions() {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth`,
    { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
  );
  if (!res.ok) throw new Error(`select push_subscriptions: HTTP ${res.status} ${await res.text()}`);
  return await res.json() as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>;
}

async function saveSubscription(sub: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }, label?: string) {
  const endpoint = String(sub?.endpoint ?? "");
  const p256dh = String(sub?.keys?.p256dh ?? "");
  const auth = String(sub?.keys?.auth ?? "");
  if (!endpoint || !p256dh || !auth) return false;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?on_conflict=endpoint`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({
      endpoint,
      p256dh,
      auth,
      device_label: label ? String(label).slice(0, 120) : null,
      last_seen_at: new Date().toISOString(),
    }),
  });
  return res.ok;
}

async function dropSubscription(endpoint: string) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`,
    {
      method: "DELETE",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: "return=minimal" },
    },
  );
  return res.ok;
}

/** جلسة التطبيق لازم تكون سارية قبل تسجيل جهاز أو إرسال تجربة */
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
    // الإشعارات للمدير بس — العميل مش بياخد تنبيهات ببيانات عملاء تانيين
    if (data.role && data.role !== "manager") return null;
    return data;
  } catch {
    return null;
  }
}

async function sendAll(changes: Change[]) {
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) throw new Error("VAPID keys are not set");
  const subs = await listSubscriptions();
  let sent = 0;
  const removed: string[] = [];
  const results: Array<{ status: number; message: string }> = [];

  for (const change of changes) {
    const payload = JSON.stringify({
      title: change.title,
      body: change.body,
      tag: change.tag,
      url: "./index.html",
      ts: Date.now(),
    });
    for (const s of subs) {
      try {
        const res = await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          { TTL: 3600, urgency: "high", timeout: 10000 },
        );
        sent++;
        results.push({ status: res.statusCode ?? 201, message: "ok" });
      } catch (e) {
        const err = e as { statusCode?: number; status?: number; body?: string; message?: string };
        const code = Number(err.statusCode ?? err.status ?? 0);
        if (code === 404 || code === 410) {
          removed.push(s.endpoint);
          await dropSubscription(s.endpoint);
          results.push({ status: code, message: "gone (subscription deleted)" });
        } else {
          results.push({ status: code, message: String(err.body ?? err.message ?? e).slice(0, 200) });
        }
      }
    }
  }

  return { subscriptions: subs.length, changes: changes.length, sent, removed: removed.length, results };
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

  const secretHeader = req.headers.get("x-push-secret") ?? "";
  const secretOk = HOOK_SECRET !== "" && secretHeader === HOOK_SECRET;
  const action = String(body.action ?? "");

  // 1) من الـ trigger: {key, old, new}
  if (secretOk && typeof body.key === "string") {
    const changes = diff(body.key, body.old, body.new);
    if (changes.length === 0) return json({ ok: true, key: body.key, changes: 0 });
    if (body.dryRun === true) return json({ ok: true, dryRun: true, changes });
    try {
      const result = await sendAll(changes);
      return json({ ok: true, key: body.key, texts: changes.map(c => c.title + " — " + c.body), ...result });
    } catch (e) {
      return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
    }
  }

  // 2) تسجيل جهاز من التطبيق
  if (action === "subscribe") {
    const session = await appSession(String(body.token ?? ""));
    if (!session) return json({ error: "unauthorized" }, 401);
    const ok = await saveSubscription(body.subscription as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }, String(body.label ?? ""));
    if (!ok) return json({ ok: false, error: "could not save subscription" }, 500);
    const subs = await listSubscriptions();
    return json({ ok: true, devices: subs.length });
  }

  // 3) إلغاء تسجيل جهاز
  if (action === "unsubscribe") {
    const session = await appSession(String(body.token ?? ""));
    if (!session) return json({ error: "unauthorized" }, 401);
    const endpoint = String(body.endpoint ?? "");
    if (!endpoint) return json({ ok: false, error: "endpoint required" }, 400);
    await dropSubscription(endpoint);
    const subs = await listSubscriptions();
    return json({ ok: true, devices: subs.length });
  }

  // 4) حالة التسجيل — للوحة التشخيص
  if (action === "status") {
    const session = await appSession(String(body.token ?? ""));
    if (!session) return json({ error: "unauthorized" }, 401);
    const subs = await listSubscriptions();
    return json({ ok: true, devices: subs.length });
  }

  // 5) إشعار تجربة — للتأكد إن المسار شغال
  if (action === "test") {
    const session = await appSession(String(body.token ?? ""));
    if (!session) return json({ error: "unauthorized" }, 401);
    try {
      const result = await sendAll([{
        title: "تجربة إشعار",
        body: "لو الإشعار ده وصلك والتطبيق مقفول، يبقى كل حاجة شغالة.",
        tag: "planet-test",
      }]);
      return json({ ok: true, ...result });
    } catch (e) {
      return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
    }
  }

  return json({ error: "unknown request" }, 400);
});
