import Link from "next/link";
export default function NotFound() {
  return <article className="page"><header><h1>Denied.</h1><p className="lede">No rule leads to this address. <Link href="/">Go to the start</Link></p></header></article>;
}
