import { ConnectionStatus } from "@/components/ConnectionStatus";

export default function HomePage() {
  return (
    <div className="app">
      <header className="app-header">
        <h1>Fiado</h1>
        <p>Libreta de fiado con cobro CoDi</p>
      </header>

      <main className="app-main">
        <section className="card" aria-labelledby="estado">
          <h2 id="estado">Estado</h2>
          <ConnectionStatus />
        </section>

        <section className="card" aria-labelledby="siguiente">
          <h2 id="siguiente">Lo que sigue</h2>
          <p>
            Aquí vivirán la lista de clientes, los fiados y el cobro. Las pantallas llegan en el
            hito 3.
          </p>
        </section>
      </main>
    </div>
  );
}
