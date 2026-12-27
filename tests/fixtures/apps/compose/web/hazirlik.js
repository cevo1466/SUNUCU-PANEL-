const { Client } = require("pg");
(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("CREATE TABLE IF NOT EXISTS kayit (id serial PRIMARY KEY, ad text)");
  await client.end();
  console.log("tablo hazir");
})();
