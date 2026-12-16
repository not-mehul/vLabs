import { useTheme } from '../context/ThemeContext.jsx';
import Icon from './Icon.jsx';

/**
 * Small light/dark switch used across the app chrome. `labelClass` adds the
 * action as text (the portal rail shows it as a tooltip).
 */
export default function ThemeToggle({ className = '', labelClass = '' }) {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className={`theme-toggle ${className}`}
      onClick={toggle}
      aria-label={`Switch to ${dark ? 'light' : 'dark'} mode`}
      title={`Switch to ${dark ? 'light' : 'dark'} mode`}
    >
      <Icon name={dark ? 'sun' : 'moon'} size={labelClass ? 21 : 18} />
      {labelClass && <span className={labelClass}>{dark ? 'Light mode' : 'Dark mode'}</span>}
    </button>
  );
}
