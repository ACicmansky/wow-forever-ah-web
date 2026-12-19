/** Segment 3: 7-day price chart, sold-low vs relist-noise bars, order-book ladder with bait flags. */
export function ItemDetail({ id }: { id: string }) {
  return (
    <section className="card">
      <h1>
        Item <span className="num">#{id}</span>
      </h1>
      <p className="muted">Price history and the live order book arrive in Segment 3.</p>
    </section>
  );
}
