const http = require("node:http");
const { Pool } = require("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", () => {});
http
  .createServer(async (request, response) => {
    try {
      if (process.env.SURUM === "bozuk") throw new Error("bilerek bozuk");
      if (request.method === "POST") await pool.query("INSERT INTO kayit (ad) VALUES ($1)", [new URL(request.url, "http://x").searchParams.get("ad")]);
      const { rows } = await pool.query("SELECT string_agg(ad, ',' ORDER BY id) AS adlar FROM kayit");
      response.end(`compose-${process.env.SURUM}-${rows[0].adlar ?? "bos"}`);
    } catch (err) {
      response.writeHead(500).end(err.message);
    }
  })
  .listen(process.env.PORT);
