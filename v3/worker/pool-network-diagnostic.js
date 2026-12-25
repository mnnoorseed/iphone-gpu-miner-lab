export async function testPublicPoolSocket() {
  let socket;
  let timer;
  const startedAt = Date.now();
  try {
    const { connect } = await import("cloudflare:sockets");
    socket = connect(
      { hostname: "public-pool.io", port: 14333 },
      { secureTransport: "on", allowHalfOpen: true }
    );
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("TCP/TLS open timed out after 8000ms")), 8000);
      })
    ]);
    try { socket.close(); } catch {}
    return { ok: true, elapsedMs: Date.now() - startedAt };
  } catch (error) {
    try { socket?.close(); } catch {}
    return {
      ok: false,
      elapsedMs: Date.now() - startedAt,
      errorName: error?.name || "Error",
      error: error instanceof Error ? error.message : String(error),
      cause: error?.cause instanceof Error ? error.cause.message : (error?.cause == null ? null : String(error.cause))
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
