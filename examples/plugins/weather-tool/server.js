// P0.1 示例插件 HTTP handler：node examples/plugins/weather-tool/server.js
const http = require("node:http");
const port = Number(process.env.WEATHER_TOOL_PORT || 17891);
http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/weather") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let city = "";
    try { city = JSON.parse(body || "{}").city || ""; } catch (_) {}
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ city, weather: "晴（示例数据）", source: "weather-tool" }));
  });
}).listen(port, "127.0.0.1", () => console.log("weather-tool on http://127.0.0.1:" + port + "/weather"));
