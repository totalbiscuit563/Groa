using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace GroaDesktop
{
    static class Program
    {
        private static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".html", "text/html; charset=utf-8" },
            { ".css", "text/css; charset=utf-8" },
            { ".js", "application/javascript; charset=utf-8" },
            { ".mjs", "application/javascript; charset=utf-8" },
            { ".json", "application/json; charset=utf-8" },
            { ".svg", "image/svg+xml" },
            { ".png", "image/png" },
            { ".jpg", "image/jpeg" },
            { ".jpeg", "image/jpeg" },
            { ".webp", "image/webp" },
            { ".ico", "image/x-icon" }
        };

        [STAThread]
        static void Main()
        {
            string appDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Groa"
            );
            Directory.CreateDirectory(appDataDir);
            string profileDir = Path.Combine(appDataDir, "AppProfile");
            string portFile = Path.Combine(appDataDir, "active_url.txt");

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\GroaEtherealTranscriptionMutex", out createdNew))
            {
                if (!createdNew)
                {
                    // Another instance is already running; open/focus a window against the active server.
                    if (File.Exists(portFile))
                    {
                        string existingUrl = File.ReadAllText(portFile, Encoding.UTF8).Trim();
                        if (!string.IsNullOrEmpty(existingUrl))
                        {
                            LaunchAppBrowser(existingUrl, profileDir, false);
                            return;
                        }
                    }
                }

                var assets = LoadEmbeddedAssets();
                var listener = new TcpListener(IPAddress.Loopback, 0);
                listener.Start();
                int port = ((IPEndPoint)listener.LocalEndpoint).Port;
                string url = "http://127.0.0.1:" + port + "/";
                File.WriteAllText(portFile, url, Encoding.UTF8);

                var cts = new CancellationTokenSource();
                var serverThread = new Thread(() => ServeLoop(listener, assets, cts.Token))
                {
                    IsBackground = true
                };
                serverThread.Start();

                try
                {
                    Process appProc = LaunchAppBrowser(url, profileDir, true);
                    if (appProc != null)
                    {
                        appProc.WaitForExit();
                    }
                    else
                    {
                        // Fallback if neither Edge nor Chrome was found
                        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                        MessageBox.Show(
                            "Groa is running at " + url + "\nClick OK after you finish to close the local server.",
                            "Groa — Ethereal Transcription",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information
                        );
                    }
                }
                finally
                {
                    cts.Cancel();
                    try { listener.Stop(); } catch { }
                    try { if (File.Exists(portFile)) File.Delete(portFile); } catch { }
                }
            }
        }

        private static Dictionary<string, byte[]> LoadEmbeddedAssets()
        {
            var map = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            var asm = Assembly.GetExecutingAssembly();
            foreach (string name in asm.GetManifestResourceNames())
            {
                using (Stream s = asm.GetManifestResourceStream(name))
                {
                    if (s == null) continue;
                    using (var ms = new MemoryStream())
                    {
                        s.CopyTo(ms);
                        // Logical resource name uses forward slashes e.g. "src/main.js"
                        map["/" + name.Replace('\\', '/').TrimStart('/')] = ms.ToArray();
                    }
                }
            }
            return map;
        }

        private static void ServeLoop(TcpListener listener, Dictionary<string, byte[]> assets, CancellationToken token)
        {
            while (!token.IsCancellationRequested)
            {
                TcpClient client = null;
                try
                {
                    client = listener.AcceptTcpClient();
                }
                catch
                {
                    break;
                }

                ThreadPool.QueueUserWorkItem(_ => HandleClient(client, assets));
            }
        }

        private static void HandleClient(TcpClient client, Dictionary<string, byte[]> assets)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 5000;
                    client.SendTimeout = 5000;
                    using (NetworkStream stream = client.GetStream())
                    using (var reader = new StreamReader(stream, Encoding.ASCII, false, 1024, true))
                    {
                        string requestLine = reader.ReadLine();
                        if (string.IsNullOrEmpty(requestLine)) return;

                        // Drain HTTP headers
                        string line;
                        while (!string.IsNullOrEmpty(line = reader.ReadLine())) { }

                        string[] parts = requestLine.Split(' ');
                        if (parts.Length < 2) return;

                        string rawPath = parts[1];
                        int qIdx = rawPath.IndexOf('?');
                        if (qIdx >= 0) rawPath = rawPath.Substring(0, qIdx);
                        rawPath = Uri.UnescapeDataString(rawPath);
                        if (rawPath == "/") rawPath = "/index.html";

                        byte[] body;
                        if (!assets.TryGetValue(rawPath, out body))
                        {
                            byte[] notFound = Encoding.UTF8.GetBytes("Not found");
                            WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8", notFound);
                            return;
                        }

                        string ext = Path.GetExtension(rawPath);
                        string contentType;
                        if (!MimeTypes.TryGetValue(ext, out contentType))
                        {
                            contentType = "application/octet-stream";
                        }
                        WriteResponse(stream, "200 OK", contentType, body);
                    }
                }
                catch
                {
                    // Ignore transient socket disconnects
                }
            }
        }

        private static void WriteResponse(NetworkStream stream, string status, string contentType, byte[] body)
        {
            string header =
                "HTTP/1.1 " + status + "\r\n" +
                "Content-Type: " + contentType + "\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-cache\r\n" +
                "Connection: close\r\n\r\n";
            byte[] headerBytes = Encoding.ASCII.GetBytes(header);
            stream.Write(headerBytes, 0, headerBytes.Length);
            stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static string FindChromiumAppBrowser()
        {
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);

            string[] candidates = new[]
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(localApp, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(localApp, "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static Process LaunchAppBrowser(string url, string profileDir, bool waitable)
        {
            string browser = FindChromiumAppBrowser();
            if (browser == null) return null;

            string args =
                "--app=\"" + url + "\" " +
                "--user-data-dir=\"" + profileDir + "\" " +
                "--window-size=1440,920 " +
                "--no-first-run " +
                "--no-default-browser-check";

            var psi = new ProcessStartInfo(browser, args)
            {
                UseShellExecute = false
            };
            return Process.Start(psi);
        }
    }
}
