const OWNER = "MABOTIAN";
const REPO = "cfnb";
const FILE_PATH = "ip.txt";
const BRANCH = "main";
const LINE_RE = /^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}#[A-Z]{2}(?: .*)?$/;

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  const bin = atob(b64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method === "GET") {
    return jsonResp({ ok: true, service: "cfnb-push" }, 200);
  }
  if (request.method !== "POST") {
    return jsonResp({ ok: false, error: "Method Not Allowed" }, 405);
  }

  const auth = (request.headers.get("Authorization") || "").trim();
  if (!/^(?:token|Bearer)\s+\S+$/i.test(auth)) {
    return jsonResp({ ok: false, error: "Missing Authorization header" }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const rawContent = typeof body.content === "string" ? body.content : "";
  const normalized = rawContent.replace(/\r\n/g, "\n").trim();
  if (!normalized || normalized.length > 4096) {
    return jsonResp({ ok: false, error: "Invalid content length" }, 400);
  }

  const lines = normalized.split("\n").map((s) => s.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > 30) {
    return jsonResp({ ok: false, error: "Invalid node count" }, 400);
  }
  for (const line of lines) {
    if (!LINE_RE.test(line)) {
      return jsonResp({ ok: false, error: `Invalid node line: ${line.slice(0, 40)}` }, 400);
    }
  }

  const finalContent = lines.join("\n") + "\n";
  const source = typeof body.source === "string" ? body.source.replace(/[^\w.-]/g, "").slice(0, 24) : "client";
  const nowStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
  const commitMsg = `Update ip.txt from ${source || "client"} on ${nowStr}`;

  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${FILE_PATH}`;
  const ghHeaders = {
    Authorization: auth,
    Accept: "application/vnd.github+json",
    "User-Agent": "cfnb-pages-push/1.0",
    "Content-Type": "application/json",
  };

  const getResp = await fetch(`${apiUrl}?ref=${BRANCH}`, {
    method: "GET",
    headers: ghHeaders,
  });

  let existingSha = null;
  if (getResp.status === 200) {
    const data = await getResp.json();
    existingSha = data.sha || null;
    if (typeof data.content === "string") {
      try {
        const prev = fromBase64Utf8(data.content).replace(/\r\n/g, "\n").trim() + "\n";
        if (prev === finalContent) {
          return jsonResp({ ok: true, changed: false, count: lines.length }, 200);
        }
      } catch {
        // Proceed with update if decode fails
      }
    }
  } else if (getResp.status !== 404) {
    const errText = await getResp.text();
    return jsonResp(
      { ok: false, step: "get", status: getResp.status, detail: errText.slice(0, 200) },
      getResp.status === 401 || getResp.status === 403 ? getResp.status : 502
    );
  }

  const putBody = {
    message: commitMsg,
    content: toBase64Utf8(finalContent),
    branch: BRANCH,
  };
  if (existingSha) {
    putBody.sha = existingSha;
  }

  const putResp = await fetch(apiUrl, {
    method: "PUT",
    headers: ghHeaders,
    body: JSON.stringify(putBody),
  });

  if (putResp.status === 200 || putResp.status === 201) {
    const res = await putResp.json();
    return jsonResp(
      {
        ok: true,
        changed: true,
        count: lines.length,
        commit: res?.commit?.sha?.slice(0, 10) || "",
      },
      200
    );
  }

  const putErr = await putResp.text();
  return jsonResp(
    { ok: false, step: "put", status: putResp.status, detail: putErr.slice(0, 200) },
    putResp.status === 401 || putResp.status === 403 ? putResp.status : 502
  );
}
