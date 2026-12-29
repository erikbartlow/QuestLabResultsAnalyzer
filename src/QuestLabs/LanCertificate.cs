using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace QuestLabs;

internal sealed class LanCertificate(string directory)
{
    private readonly Lock gate = new();
    private readonly string certificatePath = Path.Combine(directory, "tls.crt");
    private readonly string keyPath = Path.Combine(directory, "tls.key");
    private SslStreamCertificateContext? certificate;
    private DateTime loadedAt;

    public SslStreamCertificateContext Current()
    {
        lock (gate)
        {
            var modifiedAt = File.GetLastWriteTimeUtc(certificatePath);
            if (certificate is null || loadedAt != modifiedAt)
            {
                // The mounted cert-manager Secret is refreshed in place after renewal.
                // Keep the prior certificate if the symlink swaps during this read.
                try
                {
                    var leaf = X509Certificate2.CreateFromPemFile(certificatePath, keyPath);
                    var chain = new X509Certificate2Collection();
                    chain.ImportFromPemFile(certificatePath);
                    chain.RemoveAt(0);
                    certificate = SslStreamCertificateContext.Create(leaf, chain, offline: true);
                    loadedAt = modifiedAt;
                }
                catch (CryptographicException) when (certificate is not null)
                {
                }
            }
            return certificate;
        }
    }
}
