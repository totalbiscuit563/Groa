using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace GroaDesktop
{
    static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        private const int SW_RESTORE = 9;

        [STAThread]
        static void Main()
        {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\GroaNativeDesktopV2Mutex", out createdNew))
            using (var activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\GroaNativeBringToFrontV2"))
            {
                if (!createdNew)
                {
                    try { activateEvent.Set(); } catch { }
                    return;
                }

                string appDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Groa"
                );
                string binDir = Path.Combine(appDataDir, "bin");
                string webDir = Path.Combine(appDataDir, "web");
                string profileDir = Path.Combine(appDataDir, "WebView2Profile");

                Directory.CreateDirectory(binDir);
                Directory.CreateDirectory(webDir);
                Directory.CreateDirectory(profileDir);

                bool webUpdated = ExtractRuntimeAndWebAssets(binDir, webDir);
                SetDllDirectory(binDir);
                RegisterEmbeddedAssemblyResolver();

                RunDesktopApp(binDir, webDir, profileDir, activateEvent, webUpdated);
            }
        }

        private static void RegisterEmbeddedAssemblyResolver()
        {
            AppDomain.CurrentDomain.AssemblyResolve += (sender, args) =>
            {
                string simpleName = new AssemblyName(args.Name).Name;
                string resourceName = "__bin/" + simpleName + ".dll";
                var asm = Assembly.GetExecutingAssembly();
                using (Stream s = asm.GetManifestResourceStream(resourceName))
                {
                    if (s == null) return null;
                    byte[] data = new byte[s.Length];
                    int read = 0;
                    while (read < data.Length)
                    {
                        int n = s.Read(data, read, data.Length - read);
                        if (n <= 0) break;
                        read += n;
                    }
                    return Assembly.Load(data);
                }
            };
        }

        private static bool ExtractRuntimeAndWebAssets(string binDir, string webDir)
        {
            var asm = Assembly.GetExecutingAssembly();
            string exeStamp = File.GetLastWriteTimeUtc(Application.ExecutablePath).Ticks.ToString()
                + ":" + new FileInfo(Application.ExecutablePath).Length;
            string stampPath = Path.Combine(webDir, ".groa_stamp");
            bool needsWebExtract = !File.Exists(stampPath)
                || !string.Equals(File.ReadAllText(stampPath, Encoding.UTF8).Trim(), exeStamp, StringComparison.Ordinal);

            // Always verify native WebView2Loader.dll exists with matching size
            using (Stream loaderStream = asm.GetManifestResourceStream("__bin/WebView2Loader.dll"))
            {
                if (loaderStream != null)
                {
                    string loaderPath = Path.Combine(binDir, "WebView2Loader.dll");
                    if (!File.Exists(loaderPath) || new FileInfo(loaderPath).Length != loaderStream.Length)
                    {
                        using (var fs = File.Create(loaderPath))
                        {
                            loaderStream.CopyTo(fs);
                        }
                    }
                }
            }

            if (!needsWebExtract) return false;

            foreach (string resName in asm.GetManifestResourceNames())
            {
                if (resName.StartsWith("__bin/", StringComparison.OrdinalIgnoreCase)) continue;
                string relPath = resName.Replace('/', Path.DirectorySeparatorChar);
                string targetPath = Path.Combine(webDir, relPath);
                string parent = Path.GetDirectoryName(targetPath);
                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                using (Stream s = asm.GetManifestResourceStream(resName))
                {
                    if (s == null) continue;
                    using (var fs = File.Create(targetPath))
                    {
                        s.CopyTo(fs);
                    }
                }
            }

            File.WriteAllText(stampPath, exeStamp, Encoding.UTF8);
            return true;
        }

        private static void RunDesktopApp(string binDir, string webDir, string profileDir, EventWaitHandle activateEvent, bool webUpdated)
        {
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(binDir);
            }
            catch
            {
                // Best effort; SetDllDirectory is already active
            }

            using (var form = new GroaForm(webDir, profileDir, activateEvent, webUpdated))
            {
                Application.Run(form);
            }
        }

        internal static void BringFormToFront(Form form)
        {
            if (form == null || form.IsDisposed) return;
            if (IsIconic(form.Handle))
            {
                ShowWindow(form.Handle, SW_RESTORE);
            }
            form.Activate();
            SetForegroundWindow(form.Handle);
        }
    }

    internal sealed class GroaForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly string _webDir;
        private readonly string _profileDir;
        private readonly EventWaitHandle _activateEvent;
        private readonly bool _webUpdated;
        private readonly WebView2 _webView;
        private readonly JavaScriptSerializer _json;
        private volatile bool _closing;

        public GroaForm(string webDir, string profileDir, EventWaitHandle activateEvent, bool webUpdated)
        {
            _webDir = webDir;
            _profileDir = profileDir;
            _activateEvent = activateEvent;
            _webUpdated = webUpdated;
            _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

            Text = "Groa";
            BackColor = Color.FromArgb(13, 16, 23);
            ClientSize = new Size(1400, 880);
            MinimumSize = new Size(880, 600);
            StartPosition = FormStartPosition.CenterScreen;

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                AllowExternalDrop = true,
                DefaultBackgroundColor = Color.FromArgb(13, 16, 23)
            };
            Controls.Add(_webView);

            Load += OnFormLoad;
            FormClosing += (s, e) => { _closing = true; };

            var waiter = new Thread(WaitForActivateLoop) { IsBackground = true };
            waiter.Start();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int dark = 1;
                if (DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(Handle, 19, ref dark, sizeof(int));
                }
            }
            catch { }
        }

        private void WaitForActivateLoop()
        {
            while (!_closing)
            {
                try
                {
                    if (_activateEvent.WaitOne(500) && !_closing && IsHandleCreated)
                    {
                        BeginInvoke((MethodInvoker)(() => Program.BringFormToFront(this)));
                    }
                }
                catch
                {
                    break;
                }
            }
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            try
            {
                var env = await CoreWebView2Environment.CreateAsync(null, _profileDir);
                await _webView.EnsureCoreWebView2Async(env);

                var core = _webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsBuiltInErrorPageEnabled = false;

                core.SetVirtualHostNameToFolderMapping(
                    "groa.app",
                    _webDir,
                    CoreWebView2HostResourceAccessKind.Allow
                );

                if (_webUpdated)
                {
                    try
                    {
                        await core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
                    }
                    catch { }
                }

                core.NewWindowRequested += (s, ev) =>
                {
                    ev.Handled = true;
                };

                core.PermissionRequested += (s, ev) =>
                {
                    if (ev.Uri != null && ev.Uri.StartsWith("https://groa.app/", StringComparison.OrdinalIgnoreCase))
                    {
                        ev.State = CoreWebView2PermissionState.Allow;
                    }
                };

                core.WebMessageReceived += OnWebMessageReceived;
                _webView.Source = new Uri("https://groa.app/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Groa requires the Microsoft Edge WebView2 Runtime.\n\nDetails: " + ex.Message,
                    "Groa",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                Close();
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            Dictionary<string, object> req;
            try
            {
                req = _json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
            }
            catch
            {
                return;
            }
            if (req == null) return;

            string id = GetString(req, "id");
            string cmd = GetString(req, "cmd");
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(cmd)) return;

            if (cmd == "chooseSaveFolder")
            {
                // Dispatch out of WebView2 COM callback before showing modal dialog
                BeginInvoke((MethodInvoker)(() => HandleChooseSaveFolder(id)));
                return;
            }

            Task.Run(() => HandleFileCommand(id, cmd, req));
        }

        private void HandleChooseSaveFolder(string id)
        {
            try
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "Choose folder for Groa saves";
                    dlg.ShowNewFolderButton = true;
                    DialogResult res = dlg.ShowDialog(this);
                    if (res == DialogResult.OK && !string.IsNullOrEmpty(dlg.SelectedPath))
                    {
                        string name = new DirectoryInfo(dlg.SelectedPath).Name;
                        if (string.IsNullOrEmpty(name)) name = dlg.SelectedPath;
                        SendReply(new Dictionary<string, object>
                        {
                            { "id", id },
                            { "ok", true },
                            { "folderPath", dlg.SelectedPath },
                            { "folderName", name }
                        });
                    }
                    else
                    {
                        SendReply(new Dictionary<string, object>
                        {
                            { "id", id },
                            { "ok", false },
                            { "cancelled", true }
                        });
                    }
                }
            }
            catch (Exception ex)
            {
                SendError(id, ex.Message);
            }
        }

        private void HandleFileCommand(string id, string cmd, Dictionary<string, object> req)
        {
            try
            {
                string folderPath = GetString(req, "folderPath");
                string fileName = Path.GetFileName(GetString(req, "fileName"));

                if (cmd == "checkFolder")
                {
                    bool exists = !string.IsNullOrEmpty(folderPath) && Directory.Exists(folderPath);
                    string folderName = exists ? new DirectoryInfo(folderPath).Name : "";
                    if (exists && string.IsNullOrEmpty(folderName)) folderName = folderPath;
                    SendReply(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", exists },
                        { "folderPath", folderPath },
                        { "folderName", folderName }
                    });
                    return;
                }

                if (string.IsNullOrEmpty(folderPath) || !Directory.Exists(folderPath))
                {
                    SendError(id, "Saves folder is missing");
                    return;
                }

                if (cmd == "saveSessionFile")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendError(id, "Invalid session file name");
                        return;
                    }
                    string content = GetString(req, "content") ?? "";
                    string target = Path.Combine(folderPath, fileName);
                    File.WriteAllText(target, content, Encoding.UTF8);
                    SendReply(new Dictionary<string, object> { { "id", id }, { "ok", true } });
                    return;
                }

                if (cmd == "listSessionFiles")
                {
                    var items = new List<Dictionary<string, object>>();
                    var epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
                    var dirInfo = new DirectoryInfo(folderPath);
                    foreach (FileInfo fi in dirInfo.GetFiles("*.json"))
                    {
                        long ms = (long)(fi.LastWriteTimeUtc - epoch).TotalMilliseconds;
                        items.Add(new Dictionary<string, object>
                        {
                            { "name", fi.Name },
                            { "lastModified", ms },
                            { "size", fi.Length }
                        });
                    }
                    items.Sort((a, b) =>
                    {
                        long ta = Convert.ToInt64(a["lastModified"]);
                        long tb = Convert.ToInt64(b["lastModified"]);
                        int cmp = tb.CompareTo(ta);
                        return cmp != 0 ? cmp : string.Compare((string)a["name"], (string)b["name"], StringComparison.OrdinalIgnoreCase);
                    });
                    SendReply(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", true },
                        { "files", items }
                    });
                    return;
                }

                if (cmd == "readSessionFile")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendError(id, "Invalid file name");
                        return;
                    }
                    string target = Path.Combine(folderPath, fileName);
                    if (!File.Exists(target))
                    {
                        SendReply(new Dictionary<string, object> { { "id", id }, { "ok", false }, { "missing", true } });
                        return;
                    }
                    string text = File.ReadAllText(target, Encoding.UTF8);
                    SendReply(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", true },
                        { "content", text }
                    });
                    return;
                }

                if (cmd == "tryGetFile")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendReply(new Dictionary<string, object> { { "id", id }, { "ok", false } });
                        return;
                    }
                    string target = Path.Combine(folderPath, fileName);
                    if (!File.Exists(target))
                    {
                        SendReply(new Dictionary<string, object> { { "id", id }, { "ok", false } });
                        return;
                    }
                    byte[] bytes = File.ReadAllBytes(target);
                    SendReply(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", true },
                        { "name", fiSafeName(target) },
                        { "mime", GuessMimeType(target) },
                        { "base64", Convert.ToBase64String(bytes) }
                    });
                    return;
                }

                if (cmd == "hasMediaFile")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendReply(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "exists", false }, { "size", 0L } });
                        return;
                    }
                    string mediaPath = Path.Combine(folderPath, ".groa-media", fileName);
                    bool exists = File.Exists(mediaPath);
                    long sz = exists ? new FileInfo(mediaPath).Length : 0L;
                    SendReply(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "exists", exists }, { "size", sz } });
                    return;
                }

                if (cmd == "writeMediaChunk")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendError(id, "Invalid media file name");
                        return;
                    }
                    string mediaDir = Path.Combine(folderPath, ".groa-media");
                    Directory.CreateDirectory(mediaDir);
                    string target = Path.Combine(mediaDir, fileName);
                    string b64 = GetString(req, "base64") ?? "";
                    bool append = req.ContainsKey("append") && Convert.ToBoolean(req["append"]);
                    byte[] chunk = Convert.FromBase64String(b64);
                    using (var fs = new FileStream(target, append ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        fs.Write(chunk, 0, chunk.Length);
                    }
                    SendReply(new Dictionary<string, object> { { "id", id }, { "ok", true } });
                    return;
                }

                if (cmd == "tryGetMediaInfo")
                {
                    string fallbackName = Path.GetFileName(GetString(req, "fallbackName"));
                    string mediaPath = string.IsNullOrEmpty(fileName) ? "" : Path.Combine(folderPath, ".groa-media", fileName);
                    string rootPath = string.IsNullOrEmpty(fallbackName) ? "" : Path.Combine(folderPath, fallbackName);
                    string foundPath = null;
                    string scope = "media";
                    string foundName = fileName;
                    if (!string.IsNullOrEmpty(mediaPath) && File.Exists(mediaPath))
                    {
                        foundPath = mediaPath;
                    }
                    else if (!string.IsNullOrEmpty(rootPath) && File.Exists(rootPath))
                    {
                        foundPath = rootPath;
                        scope = "root";
                        foundName = fallbackName;
                    }
                    if (foundPath == null)
                    {
                        SendReply(new Dictionary<string, object> { { "id", id }, { "ok", false } });
                        return;
                    }
                    var fi = new FileInfo(foundPath);
                    SendReply(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", true },
                        { "scope", scope },
                        { "fileName", foundName },
                        { "size", fi.Length },
                        { "mime", GuessMimeType(foundPath) }
                    });
                    return;
                }

                if (cmd == "readMediaChunk")
                {
                    if (string.IsNullOrEmpty(fileName))
                    {
                        SendError(id, "Invalid media file name");
                        return;
                    }
                    string scope = GetString(req, "scope") ?? "media";
                    string target = scope == "root"
                        ? Path.Combine(folderPath, fileName)
                        : Path.Combine(folderPath, ".groa-media", fileName);
                    if (!File.Exists(target))
                    {
                        SendError(id, "Linked media file not found");
                        return;
                    }
                    long offset = req.ContainsKey("offset") ? Convert.ToInt64(req["offset"]) : 0L;
                    int length = req.ContainsKey("length") ? Convert.ToInt32(req["length"]) : 0;
                    using (var fs = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        fs.Seek(offset, SeekOrigin.Begin);
                        int toRead = (int)Math.Min(length, Math.Max(0, fs.Length - offset));
                        byte[] buf = new byte[toRead];
                        int total = 0;
                        while (total < toRead)
                        {
                            int n = fs.Read(buf, total, toRead - total);
                            if (n <= 0) break;
                            total += n;
                        }
                        if (total != buf.Length) Array.Resize(ref buf, total);
                        SendReply(new Dictionary<string, object>
                        {
                            { "id", id },
                            { "ok", true },
                            { "base64", Convert.ToBase64String(buf) }
                        });
                    }
                    return;
                }

                SendError(id, "Unknown command");
            }
            catch (Exception ex)
            {
                SendError(id, ex.Message);
            }
        }

        private static string fiSafeName(string fullPath)
        {
            return Path.GetFileName(fullPath);
        }

        private static string GuessMimeType(string path)
        {
            switch (Path.GetExtension(path).ToLowerInvariant())
            {
                case ".mp3": return "audio/mpeg";
                case ".wav": return "audio/wav";
                case ".flac": return "audio/flac";
                case ".m4a": return "audio/mp4";
                case ".ogg": return "audio/ogg";
                case ".aac": return "audio/aac";
                case ".mp4": return "video/mp4";
                case ".mov": return "video/quicktime";
                case ".webm": return "video/webm";
                case ".m4v": return "video/mp4";
                default: return "application/octet-stream";
            }
        }

        private void SendError(string id, string message)
        {
            SendReply(new Dictionary<string, object>
            {
                { "id", id },
                { "ok", false },
                { "error", message ?? "Unknown error" }
            });
        }

        private void SendReply(Dictionary<string, object> payload)
        {
            if (_closing || IsDisposed || !IsHandleCreated) return;
            string json = _json.Serialize(payload);
            try
            {
                BeginInvoke((MethodInvoker)(() =>
                {
                    if (_closing || IsDisposed || _webView.CoreWebView2 == null) return;
                    _webView.CoreWebView2.PostWebMessageAsJson(json);
                }));
            }
            catch { }
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            object val;
            return dict.TryGetValue(key, out val) && val != null ? Convert.ToString(val) : null;
        }
    }
}
