export const dynamic = "force-dynamic";
export default function Page() {
  return <p>{`next-${process.env.SURUM ?? "yok"}-${process.env.NEXT_PUBLIC_ETIKET ?? "yok"}`}</p>;
}
