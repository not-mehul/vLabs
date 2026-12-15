import { Link, NavLink, useNavigate, useLocation } from 'react-router';
import { useAuth } from '../context/AuthContext.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import Icon from './Icon.jsx';

const NAV = [
  {
    to: '/instructor',
    label: 'Sessions',
    icon: 'users',
    // The dashboard and every session monitor.
    match: (p) => p === '/instructor' || p.startsWith('/instructor/sessions/'),
  },
  {
    to: '/instructor/templates',
    label: 'Templates',
    icon: 'file',
    match: (p) => p.startsWith('/instructor/templates'),
  },
  {
    to: '/instructor/admin',
    label: 'Admin',
    icon: 'settings',
    match: (p) => p.startsWith('/instructor/admin'),
  },
];

/** Up to two initials for the account avatar at the foot of the rail. */
function initials(name = '') {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?';
}

/**
 * Chrome for the instructor portal, laid out like Verkada Command: an icon
 * rail on the left (sections at the top; theme, sign out and the account at
 * the foot), the page on the grey "back" surface beside it. Each rail item's
 * label is real text (its accessible name), shown as a tooltip on hover and
 * focus. Below 640px the rail becomes a bar across the top.
 */
export default function PortalShell({ children }) {
  const { logout, instructor } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  function handleLogout() {
    logout();
    navigate('/instructor/login', { replace: true });
  }

  const onAdminPage = location.pathname === '/instructor/admin';
  const username = instructor?.username || '';

  return (
    <div className="portal">
      <a className="skip-link" href="#portal-main">
        Skip to content
      </a>
      <nav className="rail" aria-label="Primary">
        <Link to="/instructor" className="rail__brand" title={`vLabs v${__APP_VERSION__}`}>
          <span className="brand__mark" aria-hidden="true" />
          <span className="visually-hidden">vLabs home</span>
          <span className="rail__version" aria-hidden="true">
            v{__APP_VERSION__}
          </span>
        </Link>
        <div className="rail__items">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={() => `rail__item${item.match(location.pathname) ? ' active' : ''}`}
              aria-current={item.match(location.pathname) ? 'page' : undefined}
            >
              <Icon name={item.icon} size={22} />
              <span className="rail__label">{item.label}</span>
            </NavLink>
          ))}
        </div>
        <div className="rail__foot">
          <ThemeToggle className="rail__item" labelClass="rail__label" />
          <button type="button" className="rail__item" onClick={handleLogout}>
            <Icon name="logout" size={21} />
            <span className="rail__label">Sign out</span>
          </button>
          {username && (
            <Link
              to="/instructor/admin"
              className="rail__avatar"
              title={`Signed in as ${username}`}
              aria-label={`Account: ${username}`}
            >
              {initials(username)}
            </Link>
          )}
        </div>
      </nav>
      <div className="portal__body">
        {instructor?.must_change_password && !onAdminPage && (
          <div className="banner banner--warn portal__banner" role="status">
            <span>
              <strong>You are signed in with a temporary password.</strong> Choose your own before
              running a class.
            </span>
            <Link className="btn btn--sm btn--primary" to="/instructor/admin#password">
              Change password
            </Link>
          </div>
        )}
        <main id="portal-main" className="portal__main">
          {children}
        </main>
      </div>
    </div>
  );
}
