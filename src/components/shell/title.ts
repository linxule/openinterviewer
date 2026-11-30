import { useEffect } from 'react';

/**
 * The browser tab's title while this page is shown. Next writes the layout's
 * title into the document again after every navigation, later than a page's
 * own effects, so the title is kept rather than set once: whenever the
 * document's title element says something else, it is given this text.
 */
export function useTitle(title: string) {
  useEffect(() => {
    const keep = () => {
      if (document.title !== title) document.title = title;
    };
    keep();
    const observer = new MutationObserver(keep);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);
}
