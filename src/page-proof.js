const { execFile } = require("node:child_process");
const path = require("node:path");

// Prefer the document URL. A non-editing browser toolbar can only attest to a site.
function documentUrl(handle, signal, site) {
  if (!Number.isSafeInteger(handle) || handle <= 0) return Promise.resolve("");
  const script = [
    "Add-Type -AssemblyName UIAutomationClient",
    "$root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]" + handle + ")",
    "$cond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)",
    "$doc=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)",
    "if($doc -and !$doc.Current.IsOffscreen){$doc.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty);exit}",
    ...(site ? [
      "$barCond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty,'OmniboxViewViews')",
      "$bar=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$barCond)",
      "if($bar -and !$bar.Current.HasKeyboardFocus -and !$bar.Current.IsOffscreen -and $bar.Current.AutomationId -eq 'view_1012' -and $bar.Current.ProcessId -eq $root.Current.ProcessId){'site:'+$bar.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty)}",
    ] : []),
  ].join(";");
  return new Promise(resolve => execFile(
    path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { signal, windowsHide: true, timeout: 4000, maxBuffer: 8192 },
    (err, out) => resolve(err ? "" : out.trim()),
  ));
}

async function verifyPage(target, requested, signal, site = false) {
  const expected = new URL(requested);
  const homepage = site && expected.href === expected.origin + "/";
  const actual = await documentUrl(target.h, signal, homepage);
  if (homepage && actual.startsWith("site:")) {
    const shown = actual.slice(5).toLowerCase();
    return [expected.hostname, expected.hostname.replace(/^www\./, "")].includes(shown) ? "displayed_site" : false;
  }
  try { return new URL(actual).href === new URL(requested).href; }
  catch { return false; }
}

async function captureVerifiedPage(desktopCapturer, desktop, t, url, signal, site) {
  const windows = await desktopCapturer.getSources({
    types: ["window"], thumbnailSize: { width: 1280, height: 960 }, fetchWindowIcons: false,
  });
  const image = windows.find(w => w.id.split(":")[1] === String(t.h))?.thumbnail;
  const now = desktop.identify(t.h);
  if (!image || image.isEmpty() || now.pid !== t.pid || now.title !== t.title ||
      !(await verifyPage(now, url, signal, site))) throw Object.assign(Error("无法核对新窗口的页面"), {code: "UNVERIFIED"});
  return image;
}

module.exports = { verifyPage, captureVerifiedPage };
