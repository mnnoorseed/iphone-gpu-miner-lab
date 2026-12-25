const OPEN_TIMEOUT_MS = 8000;
const RESPONSE_TIMEOUT_MS = 5000;
const MAX_RESPONSE_CHARS = 2048;

export async function probeStratumEndpoint({ hostname, port, tls, connectSocket, responseTimeoutMs = RESPONSE_TIMEOUT_MS }) {
  let socket;
  let timer;
  let reader;
  let writer;
  const startedAt = Date.now();
  const result = {
    host: hostname,
    port,
    transport: tls ? "TLS" : "TCP",
    connected: false,
    subscribeSent: false,
    responseReceived: false,
    elapsedMs: 0
  };
  try {
    if (typeof connectSocket !== "function") throw new TypeError("A socket connector is required");
    socket = connectSocket(
      { hostname, port },
      { secureTransport: tls ? "on" : "off", allowHalfOpen: true }
    );
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Socket open timed out")), OPEN_TIMEOUT_MS);
      })
    ]);
    if (timer) clearTimeout(timer);
    timer = null;
    result.connected = true;

    reader = socket.readable.getReader();
    writer = socket.writable.getWriter();
    const request = JSON.stringify({
      id: 1,
      method: "mining.subscribe",
      params: ["MiniMinerV3-network-diagnostic/1.0"]
    }) + "\n";
    await writer.write(new TextEncoder().encode(request));
    result.subscribeSent = true;

    const read = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("No Stratum response within " + responseTimeoutMs + "ms")), responseTimeoutMs);
      })
    ]);
    if (timer) clearTimeout(timer);
    timer = null;
    if (read.done) throw new Error("Pool closed the socket before a Stratum response");
    const text = new TextDecoder().decode(read.value).slice(0, MAX_RESPONSE_CHARS);
    result.responseReceived = text.trim().length > 0;
    result.responsePreview = text.replaceAll("\r", " ").replaceAll("\n", " ").slice(0, MAX_RESPONSE_CHARS);
    result.elapsedMs = Date.now() - startedAt;
    return result;
  } catch (error) {
    result.elapsedMs = Date.now() - startedAt;
    result.errorName = error?.name || "Error";
    result.error = error instanceof Error ? error.message : String(error);
    result.cause = error?.cause instanceof Error ? error.cause.message :
      (error?.cause == null ? null : String(error.cause));
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    try { await reader?.cancel(); } catch {}
    try { reader?.releaseLock(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { socket?.close(); } catch {}
  }
}

export async function testPublicPoolSocket(env) {
  const hostname = String(env?.POOL_HOST || "public-pool.io").trim();
  const tlsPort = Number(env?.POOL_PORT || 14333);
  const tcpPort = 13333;
  if (!hostname || !Number.isInteger(tlsPort) || tlsPort < 1 || tlsPort > 65535) {
    return { ok: false, error: "Public Pool endpoint configuration is invalid" };
  }

  const { connect } = await import("cloudflare:sockets");
  const [tls, tcp] = await Promise.all([
    probeStratumEndpoint({ hostname, port: tlsPort, tls: true, connectSocket: connect }),
    probeStratumEndpoint({ hostname, port: tcpPort, tls: false, connectSocket: connect })
  ]);
  return {
    ok: tls.connected && tls.responseReceived,
    testedAt: new Date().toISOString(),
    configuredProductionEndpoint: { host: hostname, port: tlsPort, transport: "TLS", protocol: "Stratum V1", poolMode: "PPLNS" },
    tls,
    tcp
  };
}
