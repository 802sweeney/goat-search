const API_BASE = 'http://localhost:5000';
const DEFAULT_TITLE = 'Capture this job into Goat Search';

chrome.action.onClicked.addListener(async (tab) => {
  setBadge('…', '#7a7f9a', 'Capturing…');

  if (!tab.id || !tab.url || !/^https?:\/\//.test(tab.url)) {
    setResult('err', "Can't capture this page — open a real job posting first.");
    return;
  }

  let captured;
  try {
    const results = await chrome.scripting.executeScript({
      // allFrames: true (2026-12-20) — a company careers page frequently embeds its real ATS
      // board (Ashby, Greenhouse, etc.) in an <iframe> rather than linking out to it, and
      // document.body.innerText/getSelection() only ever see their OWN frame's content. Without
      // this, the single top-frame version of this script silently returned just the wrapper
      // page's nav/footer chrome — no error, which is exactly what made every one of these look
      // like "nothing found" instead of an obvious, debuggable failure (confirmed for real
      // against both an Ashby-in-iframe and a Greenhouse-in-iframe careers page). activeTab
      // already grants cross-origin injection into every frame of the current tab for this one
      // user gesture — no new manifest permission needed.
      target: { tabId: tab.id, allFrames: true },
      // If the user has manually highlighted text on the page (e.g. to grab just the real JD
      // out of a noisy search-results/listing page — see the Hospitable incident this was built
      // for), capture exactly that selection instead of the whole page. Falls back to the
      // existing whole-page behavior when nothing is selected, so this is purely additive.
      func: () => {
        const selected = window.getSelection().toString().trim();
        const text = selected || document.body.innerText;
        return { url: location.href, text, fromSelection: !!selected, length: (text || '').length };
      },
    });

    // Each frame on the page returns its own result (or none at all, if injection was blocked —
    // a sandboxed iframe, a cross-origin frame with no document, etc.). Pick whichever has the
    // most text: the real job content, whether it's the top frame or an embedded board, is
    // reliably the longest thing on a real careers page — everything else (nav, a chat widget,
    // a cookie-consent frame, an ad frame) is reliably short or empty by comparison. This also
    // means the captured url is now whichever frame actually had the content — the real board's
    // own URL (e.g. the Ashby/Greenhouse embed link) when it was iframed, not just the wrapper
    // page's URL, which is strictly more useful downstream than before.
    const best = results
      .map(r => r.result)
      .filter(r => r && r.text)
      .sort((a, b) => b.length - a.length)[0];

    if (!best) {
      setResult('err', "Couldn't find any readable text on this page — try reloading it first.");
      return;
    }
    captured = best;
  } catch (e) {
    setResult('err', 'Could not read this page — try reloading it first.');
    return;
  }

  let res, body;
  try {
    res = await fetch(`${API_BASE}/api/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(captured),
    });
    body = await res.json();
  } catch (e) {
    setResult('err', "Couldn't reach Goat Search — is it running? (python job_checker.py)");
    return;
  }

  if (!res.ok || body.action === 'error') {
    setResult('err', body.error || 'Something went wrong.');
    return;
  }

  const title = (body.job && body.job.title) || body.title || '';
  const company = (body.job && body.job.company_name) || body.company_name || '';
  const label = title && company ? `${title} — ${company}` : (title || 'this job');
  const selectionNote = captured.fromSelection ? ' (from your selected text)' : '';

  const reasonLabel = body.reason === 'not_remote' ? 'not remote' : 'not software-relevant';
  const messages = {
    attached:  `Attached description to "${label}"${selectionNote}.`,
    matched:   `Matched by title/company — attached to "${label}"${selectionNote}.`,
    duplicate: `Already tracked — "${label}" was captured before from a different page.`,
    created:   `Created new tracked job: "${label}"${selectionNote}.`,
    excluded:  `Not saved — ${reasonLabel}: ${body.reasoning || ''}`,
  };

  if (body.action === 'excluded' || body.action === 'duplicate') {
    setResult('warn', messages[body.action]);
  } else {
    setResult('ok', messages[body.action] || 'Captured.');
  }
});

// Badge rendered directly by Chrome on the toolbar icon — not routed through the OS
// notification system at all, so it can't be silenced by macOS notification permissions
// the way chrome.notifications can.
function setBadge(text, color, title) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title });
}

function setResult(kind, message) {
  const colors = { ok: '#3ecf8e', warn: '#f4c54a', err: '#f86a6a' };
  const badgeText = { ok: '✓', warn: '–', err: '✕' };
  setBadge(badgeText[kind], colors[kind], message);
  // Clear the badge after a while so it doesn't stay stuck forever; the last message stays
  // as the tooltip a bit longer in case the user checks back before hovering.
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 8000);
  setTimeout(() => chrome.action.setTitle({ title: DEFAULT_TITLE }), 30000);
}
