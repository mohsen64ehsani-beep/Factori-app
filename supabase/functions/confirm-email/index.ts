import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";

const allowedTypes = new Set(["email", "signup", "invite", "recovery", "magiclink", "email_change"]);

const headers = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src https://rtlwztotaolbnjdtsjqy.supabase.co; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function page(tokenHash: string, type: string) {
  const token = JSON.stringify(tokenHash).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\\u2028/g, "\\u2028").replace(/\\u2029/g, "\\u2029");
  const verifyType = JSON.stringify(type);
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>تأیید ایمیل فاکتوری</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:#f3f5fb;color:#1d2940;font-family:Tahoma,Arial,sans-serif}
main{width:min(100%,480px);background:#fff;border:1px solid #e6eaf1;border-radius:22px;padding:32px 26px;text-align:center;box-shadow:0 18px 55px #1e315012}
.logo{font-size:27px;font-weight:900;color:#3154bb}h1{font-size:21px;margin:22px 0 12px}p{font-size:14px;line-height:2.2;color:#64748b}
button,a{display:inline-block;border:0;border-radius:13px;padding:14px 24px;background:#3154bb;color:#fff;text-decoration:none;font:700 15px Tahoma;cursor:pointer;margin-top:14px;width:100%}
button:disabled{opacity:.6;cursor:wait}.muted{font-size:12px;color:#94a3b8}.error{color:#b42318!important}.success{color:#087443!important}
</style></head>
<body><main>
<div class="logo">فاکتوری</div>
<h1 id="heading">تأیید نشانی ایمیل</h1>
<p id="message">برای فعال‌سازی حساب، دکمه زیر را انتخاب کنید. باز شدن این صفحه به‌تنهایی لینک تأیید را مصرف نمی‌کند.</p>
<button id="confirm">تأیید ایمیل و ورود به فاکتوری</button>
<p id="status" class="muted">این مرحله فقط پس از انتخاب دکمه انجام می‌شود.</p>
</main>
<script>
const tokenHash=${token};
const type=${verifyType};
const button=document.getElementById('confirm');
const message=document.getElementById('message');
const status=document.getElementById('status');
let deepLink='';
button.addEventListener('click',async()=>{
 if(button.disabled)return;
 button.disabled=true;button.textContent='در حال تأیید ایمیل…';status.textContent='لطفاً چند لحظه صبر کنید.';
 try{
  const response=await fetch(location.pathname+location.search,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token_hash:tokenHash,type})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.access_token||!result.refresh_token)throw new Error(result.message||'تأیید ایمیل انجام نشد.');
  const params=new URLSearchParams({access_token:result.access_token,refresh_token:result.refresh_token,token_type:result.token_type||'bearer',expires_in:String(result.expires_in||3600)});
  deepLink='com.factori.app://auth/callback#'+params.toString();
  document.getElementById('heading').textContent='ایمیل شما تأیید شد';
  message.textContent='حساب شما فعال شد. اکنون فاکتوری را باز کنید تا وارد حساب شوید.';
  status.textContent='در حال باز کردن برنامه…';
  button.textContent='باز کردن فاکتوری';
  button.disabled=false;
  button.onclick=()=>{location.href=deepLink};
  location.href=deepLink;
 }catch(error){
  document.getElementById('heading').textContent='تأیید ایمیل انجام نشد';
  message.textContent=error.message==='Email link is invalid or has expired'||error.message==='Token has expired or is invalid'
   ?'این پیوند قبلاً استفاده شده یا اعتبار آن تمام شده است. از صفحه ورود، درخواست پیوند تازه کنید.'
   :'در تأیید ایمیل مشکلی پیش آمد. لطفاً دوباره تلاش کنید.';
  message.className='error';status.textContent='برای جلوگیری از مصرف ناخواسته پیوند، صفحه را نبندید و در صورت تکرار از پشتیبانی کمک بگیرید.';
  button.textContent='تلاش دوباره';button.disabled=false;
 }
});
</script></body></html>`;
}

Deno.serve(async (req: Request) => {
  const incoming = new URL(req.url);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, apikey, authorization",
      "cache-control": "no-store",
    }});
  }

  if (req.method === "GET") {
    const tokenHash = incoming.searchParams.get("token_hash") || "";
    const type = incoming.searchParams.get("type") || "";
    if (!tokenHash || tokenHash.length > 2048 || !allowedTypes.has(type)) {
      return new Response("پیوند تأیید ناقص یا نامعتبر است.", {
        status: 400,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }

    // Supabase Edge Functions rewrite text/html responses to text/plain.
    // Serve the confirmation UI from GitHub Pages and keep this function as a JSON API.
    const destination = new URL("https://mohsen64ehsani-beep.github.io/Factori-app/confirm-email.html");
    destination.searchParams.set("token_hash", tokenHash);
    destination.searchParams.set("type", type);
    return new Response(null, {
      status: 302,
      headers: {
        "location": destination.toString(),
        "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
        "referrer-policy": "no-referrer",
      },
    });
  }

  if (req.method === "POST") {
    try {
      if (!SUPABASE_KEY) throw new Error("Auth public key is not configured");
      const body = await req.json().catch(() => ({}));
      const tokenHash = String(body?.token_hash || "");
      const type = String(body?.type || "");
      if (!tokenHash || tokenHash.length > 2048 || !allowedTypes.has(type)) {
        return Response.json({ message: "پیوند تأیید ناقص یا نامعتبر است." }, { status: 400, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
      }
      const client = createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      });
      const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: type as "email" });
      if (error) {
        const expired = error.code === "otp_expired" || /expired|invalid/i.test(error.message || "");
        return Response.json({ message: expired ? "Email link is invalid or has expired" : "Email verification failed" }, { status: 400, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
      }
      if (!data.session?.access_token || !data.session?.refresh_token) {
        return Response.json({ message: "Email was verified but no login session was returned" }, { status: 502, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
      }
      return Response.json({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        token_type: data.session.token_type,
        expires_in: data.session.expires_in,
      }, { headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
    } catch (error) {
      console.error("Email confirmation POST failed", error instanceof Error ? error.message : String(error));
      return Response.json({ message: "Email verification failed" }, { status: 500, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
    }
  }

  return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });
});
