const OPEN_TIMEOUT_MS = 8000;
const RESPONSE_TIMEOUT_MS = 5000;
const DNS_TIMEOUT_MS = 5000;
const MAX_RESPONSE_CHARS = 2048;
const MAX_DIRECT_IPS = 3;

export async function resolvePublicPoolDns(hostname = "public-pool.io", fetchImpl = fetch) {
  const lookup = async type => {
    const url = new URL("https://cloudflare-dns.com/dns-query");
    url.searchParams.set("name", hostname);
    url.searchParams.set("type", type);
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(DNS_TIMEOUT_MS)
      });
      const payload = await response.json();
      return {
        type,
        httpStatus: response.status,
        dnsStatus: payload.Status ?? null,
        answers: Array.isArray(payload.Answer)
          ? payload.Answer.filter(answer => answer.type === (type === "A" ? 1 : 28))
              .map(answer => ({ address: String(answer.data), ttl: answer.TTL }))
          : []
      };
    } catch (error) {
      return { type, error: error instanceof Error ? error.message : String(error), answers: [] };
    }
  };
  const [a, aaaa] = await Promise.all([lookup("A"), lookup("AAAA")]);
  return { hostname, a, aaaa };
}

function socketError(result, error) {
  result.errorName = error?.name || "Error";
  result.error = error instanceof Error ? error.message : String(error);
  result.cause = error?.cause instanceof Error ? error.cause.message :
    (error?.cause == null ? null : String(error.cause));
}

export async function probeRawTcp({ hostname, port, connectSocket, timeoutMs = OPEN_TIMEOUT_MS }) {
  let socket;
  let timer;
  const startedAt = Date.now();
  const result = { host: hostname, port, transport: "TCP-open-only", connected: false, elapsedMs: 0 };
  try {
    if (typeof connectSocket !== "function") throw new TypeError("A socket connector is required");
    socket = connectSocket({ hostname, port }, { secureTransport: "off", allowHalfOpen: true });
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Socket open timed out")), timeoutMs);
      })
    ]);
    result.connected = true;
  } catch (error) {
    socketError(result, error);
  } finally {
    if (timer) clearTimeout(timer);
    try { socket?.close(); } catch {}
    result.elapsedMs = Date.now() - startedAt;
  }
  return result;
}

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
      params: ["MiniMinerV3-network-diagnostic/2.0"]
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
    socketError(result, error);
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
  const dns = await resolvePublicPoolDns(hostname);
  const ipv4 = [...new Set((dns.a?.answers || []).map(answer => answer.address)
    .filter(address => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)))].slice(0, MAX_DIRECT_IPS);

  const [tls, tcp, rawHostnameTlsPort, rawHostnameTcpPort, control587, control993] = await Promise.all([
    probeStratumEndpoint({ hostname, port: tlsPort, tls: true, connectSocket: connect }),
    probeStratumEndpoint({ hostname, port: tcpPort, tls: false, connectSocket: connect }),
    probeRawTcp({ hostname, port: tlsPort, connectSocket: connect }),
    probeRawTcp({ hostname, port: tcpPort, connectSocket: connect }),
    // External non-HTTP TCP control services. No application data or credentials are sent.
    probeRawTcp({ hostname: "smtp.gmail.com", port: 587, connectSocket: connect }),
    probeRawTcp({ hostname: "imap.gmail.com", port: 993, connectSocket: connect })
  ]);

  const directIpTcp = await Promise.all(ipv4.map(async address => {
    const [tlsPortProbe, tcpPortProbe] = await Promise.all([
      probeRawTcp({ hostname: address, port: tlsPort, connectSocket: connect }),
      probeRawTcp({ hostname: address, port: tcpPort, connectSocket: connect })
    ]);
    return { address, tlsPort: tlsPortProbe, tcpPort: tcpPortProbe };
  }));

  return {
    ok: tls.connected && tls.responseReceived,
    testedAt: new Date().toISOString(),
    configuredProductionEndpoint: { host: hostname, port: tlsPort, transport: "TLS", protocol: "Stratum V1", poolMode: "PPLNS" },
    dns,
    rawTcp: { hostnameTlsPort: rawHostnameTlsPort, hostnameTcpPort: rawHostnameTcpPort, directIp: directIpTcp },
    controlConnectivity: {
      purpose: "Independent non-HTTP outbound TCP controls; no application data or credentials are sent",
      smtpSubmissionPort587: control587,
      imapsPort993: control993
    },
    tls,
    tcp
  };
}
