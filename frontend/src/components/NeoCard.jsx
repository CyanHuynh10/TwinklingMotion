// Thẻ nội dung chuẩn phong cách Neobrutalism
export function NeoCard({ title, icon: Icon, accent = 'default', action = null, children }) {
  const headerAccentClass =
    accent === 'yellow'
      ? 'neo-card-header--yellow'
      : accent === 'cyan'
        ? 'neo-card-header--cyan'
        : accent === 'lavender'
          ? 'neo-card-header--lavender'
          : '';

  return (
    <section className="neo-card">
      {title && (
        <header className={`neo-card-header ${headerAccentClass}`.trim()}>
          <h2 className="neo-card-title">
            {Icon && <Icon size={18} strokeWidth={2.5} aria-hidden="true" />}
            <span>{title}</span>
          </h2>
          {action}
        </header>
      )}
      <div className="neo-card-body">{children}</div>
    </section>
  );
}
