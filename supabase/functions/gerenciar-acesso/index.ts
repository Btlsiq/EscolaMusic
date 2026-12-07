import { createClient } from "npm:@supabase/supabase-js@2.89.0";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return response(405, { message: "Método inválido." });
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return response(401, { message: "Entre na conta de administração." });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serverKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serverKey) return response(503, { message: "Função ainda sem configuração." });
    const server = createClient(url, serverKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const auth = await server.auth.getUser(bearer[1]);
    if (auth.error || !auth.data.user) return response(401, { message: "Sessão inválida." });

    let input;
    try { input = await request.json(); }
    catch { return response(400, { message: "Solicitação inválida." }); }
    const { profileId, password } = input ?? {};
    if (typeof profileId !== "string" || profileId.length < 1 || profileId.length > 200 ||
        typeof password !== "string" || [...password].length < 10 ||
        new TextEncoder().encode(password).length > 72) {
      return response(400, { message: "Use uma senha de 10 ou mais caracteres e até 72 bytes." });
    }

    const target = await server.rpc("cassimiro_portal_target", {
      actor_id: auth.data.user.id,
      profile_id: profileId,
    });
    if (target.error) return response(403, { message: "Acesso negado ou cadastro sem código válido." });

    if (target.data.authId) {
      const update = await server.auth.admin.updateUserById(target.data.authId, { password });
      if (update.error) return response(409, { message: "A troca foi recusada. Confira a política de senha do Supabase e tente outra." });
    } else {
      const result = await server.auth.admin.createUser({
        email: target.data.email,
        password,
        email_confirm: true,
        app_metadata: { cassimiro_portal_id: profileId },
      });
      if (result.error) return response(409, {
        message: "Não foi possível criar o acesso. Use outra senha ou confira se o código já está ocupado no Supabase.",
      });
    }
    return response(200, { ok: true });
  } catch {
    return response(500, { message: "Falha ao concluir. Tente novamente." });
  }
});
