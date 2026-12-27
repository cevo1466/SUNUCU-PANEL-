export const dynamic = "force-dynamic";
export function GET() {
  return new Response(process.env.BOZUK ? "bozuk" : `saglam ${process.env.SURUM}`, { status: process.env.BOZUK ? 500 : 200 });
}
