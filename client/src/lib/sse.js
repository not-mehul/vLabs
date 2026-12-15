/**
 * Minimal Server-Sent Events parser for the live-update streams (read with
 * fetch so the token stays in the Authorization header, not the URL).
 * Feed it text as it arrives; it returns the complete events so far and
 * keeps the unfinished tail. Comment lines (": ping") are ignored.
 *
 * @returns {{ push(text: string): Array<{ event: string, data: any }> }}
 */
export function createSseParser() {
  let buf = '';
  return {
    push(text) {
      buf += text.replace(/\r\n?/g, '\n');
      const out = [];
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          if (!line || line.startsWith(':')) continue;
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
          if (field === 'event') event = value;
          else if (field === 'data') data.push(value);
        }
        if (!data.length && event === 'message') continue; // retry: / comments only
        let parsed = null;
        try {
          parsed = data.length ? JSON.parse(data.join('\n')) : null;
        } catch {
          parsed = data.join('\n');
        }
        out.push({ event, data: parsed });
      }
      return out;
    },
  };
}
