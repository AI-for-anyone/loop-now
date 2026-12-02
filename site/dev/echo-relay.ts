// A stand-in for the relay Worker in local runs (npm run dev:echo-relay): it answers every request with what it received
// (method, address, headers, body) as JSON, so a run can check that the site Worker forwards requests unchanged.
// Never deployed.
export default {
  async fetch(request: Request): Promise<Response> {
    const body = await request.text()
    return Response.json(
      {
        relay: 'echo',
        method: request.method,
        url: request.url,
        headers: Object.fromEntries(request.headers),
        body
      },
      { headers: { 'X-Echo-Relay': '1' } }
    )
  }
}
