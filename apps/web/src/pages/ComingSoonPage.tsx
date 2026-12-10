/** Placeholder for routes delivered by later tickets; still a proper empty state. */
export function ComingSoonPage({ title, ticket }: { title: string; ticket: string }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-gray-600">This page arrives with {ticket}.</p>
    </section>
  );
}
