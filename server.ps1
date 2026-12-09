param(
  [int]$Port = 8080,
  [string]$Root = "c:\Users\Mr\Downloads\arpan"
)

$code = @"
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

public class FastStaticServer {
    private static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { ".html", "text/html; charset=utf-8" },
        { ".css",  "text/css; charset=utf-8" },
        { ".js",   "application/javascript; charset=utf-8" },
        { ".jpg",  "image/jpeg" }
    };

    private static readonly HashSet<string> AllowedExactRoutes = new HashSet<string>(StringComparer.Ordinal) {
        "/index.html",
        "/styles.css",
        "/app.js"
    };

    private static readonly HashSet<string> AllowedServices = new HashSet<string>(StringComparer.Ordinal) {
        "Website Development",
        "Business Websites",
        "E-commerce Websites",
        "Landing Page Design",
        "UI/UX Design",
        "Website Redesign"
    };

    private static readonly Regex FramePathRegex = new Regex(@"^/frames/(seq_hands|seq_cosmic|seq_universe)/ezgif-frame-\d{3}\.jpg$", RegexOptions.Compiled);
    private static readonly Regex EmailRegex = new Regex(@"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$", RegexOptions.Compiled);

    private static string _root;
    private static string _rootWithSep;
    private static int _port;
    private static readonly object _logLock = new object();
    private static readonly ConcurrentDictionary<string, Queue<DateTime>> _rateLimits = new ConcurrentDictionary<string, Queue<DateTime>>();

    private const int MaxBodyBytes = 8192;
    private const int MaxHeaders = 40;
    private const int RateLimitMaxRequests = 5;
    private static readonly TimeSpan RateLimitWindow = TimeSpan.FromMinutes(1);

    private const string SecurityHeaders =
        "X-Content-Type-Options: nosniff\r\n" +
        "X-Frame-Options: DENY\r\n" +
        "Referrer-Policy: strict-origin-when-cross-origin\r\n" +
        "Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()\r\n" +
        "Cross-Origin-Opener-Policy: same-origin\r\n" +
        "Cross-Origin-Resource-Policy: same-origin\r\n" +
        "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob:; connect-src 'self' https://formsubmit.co; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self' https://formsubmit.co\r\n";

    public static void Run(string root, int startPort) {
        _root = Path.GetFullPath(root);
        _rootWithSep = _root.EndsWith(Path.DirectorySeparatorChar.ToString()) ? _root : _root + Path.DirectorySeparatorChar;

        TcpListener listener = null;
        int port = startPort;
        for (int p = startPort; p < startPort + 20; p++) {
            try {
                var l = new TcpListener(IPAddress.Loopback, p);
                l.Start(128);
                listener = l;
                port = p;
                break;
            } catch { }
        }
        if (listener == null) throw new Exception("No free port found");
        _port = port;

        Console.WriteLine("Serving " + _root + " at http://localhost:" + port + "/");
        Console.Out.Flush();

        while (true) {
            TcpClient client = listener.AcceptTcpClient();
            ThreadPool.QueueUserWorkItem(HandleClient, client);
        }
    }

    private static bool IsRateLimited(string ip) {
        DateTime now = DateTime.UtcNow;
        var queue = _rateLimits.GetOrAdd(ip, _ => new Queue<DateTime>());
        lock (queue) {
            while (queue.Count > 0 && (now - queue.Peek()) > RateLimitWindow) {
                queue.Dequeue();
            }
            if (queue.Count >= RateLimitMaxRequests) {
                return true;
            }
            queue.Enqueue(now);
            return false;
        }
    }

    private static bool IsSameOrigin(string originHeader) {
        if (string.IsNullOrEmpty(originHeader)) return false;
        return originHeader.Equals("http://localhost:" + _port, StringComparison.OrdinalIgnoreCase) ||
               originHeader.Equals("http://127.0.0.1:" + _port, StringComparison.OrdinalIgnoreCase);
    }

    private static string CleanSingleLine(string value, int maxLen) {
        if (string.IsNullOrEmpty(value)) return "";
        var sb = new StringBuilder(Math.Min(value.Length, maxLen));
        foreach (char c in value) {
            if (c >= 32 && c != 127) sb.Append(c);
            else sb.Append(' ');
            if (sb.Length >= maxLen) break;
        }
        return sb.ToString().Trim();
    }

    private static string CleanMessage(string value, int maxLen) {
        if (string.IsNullOrEmpty(value)) return "";
        var sb = new StringBuilder(Math.Min(value.Length, maxLen));
        foreach (char c in value) {
            if (c == '\n' || c == '\r' || c == '\t' || (c >= 32 && c != 127)) sb.Append(c);
            if (sb.Length >= maxLen) break;
        }
        return sb.ToString().Trim();
    }

    private static void WriteResponse(Stream stream, string status, string contentType, byte[] body, string cacheControl, bool keepAlive, bool headOnly) {
        string conn = keepAlive ? "keep-alive" : "close";
        string headers =
            "HTTP/1.1 " + status + "\r\n" +
            "Content-Type: " + contentType + "\r\n" +
            "Content-Length: " + body.Length + "\r\n" +
            "Cache-Control: " + cacheControl + "\r\n" +
            SecurityHeaders +
            "Connection: " + conn + "\r\n\r\n";
        byte[] headerBytes = Encoding.ASCII.GetBytes(headers);
        stream.Write(headerBytes, 0, headerBytes.Length);
        if (!headOnly && body.Length > 0) {
            stream.Write(body, 0, body.Length);
        }
        stream.Flush();
    }

    private static void HandleClient(object state) {
        using (var client = (TcpClient)state) {
            client.ReceiveTimeout = 5000;
            client.SendTimeout = 10000;
            client.NoDelay = true;
            string remoteIp = "127.0.0.1";
            try {
                var ep = client.Client.RemoteEndPoint as IPEndPoint;
                if (ep != null) remoteIp = ep.Address.ToString();
            } catch { }

            try {
                using (var stream = client.GetStream())
                using (var reader = new StreamReader(stream, Encoding.UTF8, false, 4096, true)) {
                    while (true) {
                        string requestLine = reader.ReadLine();
                        if (string.IsNullOrWhiteSpace(requestLine)) break;
                        if (requestLine.Length > 2048) {
                            WriteResponse(stream, "414 URI Too Long", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("URI Too Long"), "no-store", false, false);
                            break;
                        }

                        bool keepAlive = true;
                        int contentLength = 0;
                        string contentTypeHeader = "";
                        string originHeader = "";
                        int headerCount = 0;
                        bool badHeaders = false;

                        while (true) {
                            string headerLine = reader.ReadLine();
                            if (string.IsNullOrEmpty(headerLine)) break;
                            headerCount++;
                            if (headerCount > MaxHeaders || headerLine.Length > 4096) {
                                badHeaders = true;
                                break;
                            }
                            if (headerLine.StartsWith("Connection:", StringComparison.OrdinalIgnoreCase) &&
                                headerLine.IndexOf("close", StringComparison.OrdinalIgnoreCase) >= 0) {
                                keepAlive = false;
                            } else if (headerLine.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)) {
                                int.TryParse(headerLine.Substring(15).Trim(), out contentLength);
                            } else if (headerLine.StartsWith("Content-Type:", StringComparison.OrdinalIgnoreCase)) {
                                contentTypeHeader = headerLine.Substring(13).Trim();
                            } else if (headerLine.StartsWith("Origin:", StringComparison.OrdinalIgnoreCase)) {
                                originHeader = headerLine.Substring(7).Trim();
                            }
                        }

                        if (badHeaders) {
                            WriteResponse(stream, "400 Bad Request", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Bad Request"), "no-store", false, false);
                            break;
                        }

                        string[] parts = requestLine.Split(' ');
                        string method = parts.Length >= 1 ? parts[0].ToUpperInvariant() : "GET";
                        string rawPath = parts.Length >= 2 ? parts[1] : "/";
                        int qIdx = rawPath.IndexOf('?');
                        string cleanPath = qIdx >= 0 ? rawPath.Substring(0, qIdx) : rawPath;

                        if (method == "POST" && cleanPath == "/api/inquiry") {
                            if (!IsSameOrigin(originHeader)) {
                                WriteResponse(stream, "403 Forbidden", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"forbidden\"}"), "no-store", false, false);
                                break;
                            }
                            if (IsRateLimited(remoteIp)) {
                                WriteResponse(stream, "429 Too Many Requests", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"rate_limited\"}"), "no-store", false, false);
                                break;
                            }
                            if (contentLength <= 0 || contentLength > MaxBodyBytes) {
                                WriteResponse(stream, "413 Payload Too Large", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"invalid_size\"}"), "no-store", false, false);
                                break;
                            }
                            if (contentTypeHeader.IndexOf("application/json", StringComparison.OrdinalIgnoreCase) < 0) {
                                WriteResponse(stream, "415 Unsupported Media Type", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"invalid_media_type\"}"), "no-store", false, false);
                                break;
                            }

                            char[] buf = new char[contentLength];
                            int readTotal = 0;
                            while (readTotal < buf.Length) {
                                int n = reader.Read(buf, readTotal, buf.Length - readTotal);
                                if (n <= 0) break;
                                readTotal += n;
                            }
                            string payload = new string(buf, 0, readTotal).Trim();

                            try {
                                var serializer = new JavaScriptSerializer();
                                var obj = serializer.DeserializeObject(payload) as Dictionary<string, object>;
                                if (obj == null) throw new Exception("Invalid JSON");

                                string honey = obj.ContainsKey("_honey") ? Convert.ToString(obj["_honey"]) : "";
                                if (!string.IsNullOrWhiteSpace(honey)) {
                                    WriteResponse(stream, "400 Bad Request", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"rejected\"}"), "no-store", keepAlive, false);
                                    if (!keepAlive) break;
                                    continue;
                                }

                                string name = CleanSingleLine(obj.ContainsKey("name") ? Convert.ToString(obj["name"]) : "", 100);
                                string email = CleanSingleLine(obj.ContainsKey("email") ? Convert.ToString(obj["email"]) : "", 150);
                                string service = CleanSingleLine(obj.ContainsKey("service") ? Convert.ToString(obj["service"]) : "", 60);
                                string message = CleanMessage(obj.ContainsKey("message") ? Convert.ToString(obj["message"]) : "", 2000);

                                if (string.IsNullOrEmpty(name) || !EmailRegex.IsMatch(email) || !AllowedServices.Contains(service) || string.IsNullOrEmpty(message)) {
                                    WriteResponse(stream, "400 Bad Request", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"validation_failed\"}"), "no-store", keepAlive, false);
                                    if (!keepAlive) break;
                                    continue;
                                }

                                var safeRecord = new Dictionary<string, object> {
                                    { "name", name },
                                    { "email", email },
                                    { "service", service },
                                    { "message", message },
                                    { "ip", remoteIp },
                                    { "receivedAt", DateTime.UtcNow.ToString("o") }
                                };
                                string safeJson = serializer.Serialize(safeRecord);
                                lock (_logLock) {
                                    File.AppendAllText(Path.Combine(_root, "inquiries.jsonl"), safeJson + Environment.NewLine, Encoding.UTF8);
                                }
                                WriteResponse(stream, "200 OK", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":true}"), "no-store", keepAlive, false);
                            } catch {
                                WriteResponse(stream, "400 Bad Request", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"invalid_payload\"}"), "no-store", keepAlive, false);
                            }
                            if (!keepAlive) break;
                            continue;
                        }

                        if (method != "GET" && method != "HEAD") {
                            WriteResponse(stream, "405 Method Not Allowed", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Method Not Allowed"), "no-store", false, false);
                            break;
                        }

                        bool headOnly = (method == "HEAD");
                        if (cleanPath == "/") cleanPath = "/index.html";

                        // Strict route allowlist: only index.html, styles.css, app.js, and verified frame JPGs
                        if (!AllowedExactRoutes.Contains(cleanPath) && !FramePathRegex.IsMatch(cleanPath)) {
                            WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"), "no-store", keepAlive, headOnly);
                            if (!keepAlive) break;
                            continue;
                        }

                        string relPath = cleanPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
                        string fullPath = Path.GetFullPath(Path.Combine(_root, relPath));

                        if (fullPath.StartsWith(_rootWithSep, StringComparison.OrdinalIgnoreCase) && File.Exists(fullPath)) {
                            string ext = Path.GetExtension(fullPath);
                            string mime;
                            if (!MimeTypes.TryGetValue(ext, out mime)) mime = "application/octet-stream";
                            byte[] body = File.ReadAllBytes(fullPath);
                            string cache = ext.Equals(".jpg", StringComparison.OrdinalIgnoreCase) ? "public, max-age=3600" : "no-cache";
                            WriteResponse(stream, "200 OK", mime, body, cache, keepAlive, headOnly);
                        } else {
                            WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"), "no-store", keepAlive, headOnly);
                        }
                        if (!keepAlive) break;
                    }
                }
            } catch { }
        }
    }
}
"@

Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition $code
[FastStaticServer]::Run($Root, $Port)
