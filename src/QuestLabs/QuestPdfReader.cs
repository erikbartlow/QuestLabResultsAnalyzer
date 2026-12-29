using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Content;

namespace QuestLabs;

internal sealed partial class QuestPdfReader(byte[] patientSecret)
{
    private const int MaxPages = 40;
    internal const int MaxBytes = 10 * 1024 * 1024;

    public ParsedReport Read(byte[] pdf, CancellationToken cancellationToken)
    {
        if (!pdf.AsSpan().StartsWith("%PDF-"u8))
            throw new ReportFormatException("Choose a Quest Diagnostics PDF.");

        using var document = PdfDocument.Open(pdf);
        if (document.NumberOfPages is < 1 or > MaxPages)
            throw new ReportFormatException($"A report must contain between 1 and {MaxPages} pages.");

        var firstPage = document.GetPage(1);
        // Restore the spaces between first-page metadata columns.
        var metadata = string.Join('\n', Rows(firstPage).Select(row => ReadText(row, 0, 612)));

        var patient = ReadField(metadata, "Patient ID");
        var dob = ReadDate(metadata, "DOB");
        var collected = ReadDate(metadata, "Collected");
        if (patient.Length == 0 || dob is null || collected is null)
            throw new ReportFormatException("The patient ID, birth date or collection date could not be read. Choose a text-based Quest patient report.");

        var report = ParseResults(document, cancellationToken);
        if (report.Count == 0)
            throw new ReportFormatException("No analyte results could be read. Choose a text-based Quest patient report.");

        var key = HMACSHA256.HashData(patientSecret, Encoding.UTF8.GetBytes(
            $"{patient.ToUpperInvariant()}\n{dob.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}"));
        var fasting = ReadField(metadata, "Fasting").ToUpperInvariant() switch
        {
            "Y" or "YES" => "Yes",
            "N" or "NO" => "No",
            _ => "Unspecified"
        };
        return new(new(0, collected.Value, ReadDate(metadata, "Reported"), fasting, report),
            key, SHA256.HashData(pdf));
    }

    private static List<LabResult> ParseResults(PdfDocument document, CancellationToken cancellationToken)
    {
        var results = new List<LabResult>();
        var panel = "";
        var previousHeading = "";
        var sawHeader = false;
        for (var pageNumber = 1; pageNumber <= document.NumberOfPages; pageNumber++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            foreach (var row in Rows(document.GetPage(pageNumber)))
            {
                var left = ReadText(row, 50, 277).TrimStart('▲', '△', '⚠', '!', ' ');
                var value = ReadText(row.Where(letter => X(letter) + Width(letter) < 364), 279, 363);
                var reference = ReadText(row, 363, 580);
                if (left.Equals("Analyte", StringComparison.OrdinalIgnoreCase) &&
                    value.Equals("Value", StringComparison.OrdinalIgnoreCase))
                {
                    panel = previousHeading;
                    previousHeading = "";
                    sawHeader = true;
                    continue;
                }

                var leftLetters = row.Where(letter => X(letter) is >= 50 and < 277).ToArray();
                var bold = leftLetters.Any(letter => letter.FontName?.Contains("Bold", StringComparison.OrdinalIgnoreCase) == true);
                if (bold && value.Length == 0 && reference.Length == 0 && left.Length is > 1 and <= 140)
                {
                    if (!left.Equals("COMMENT", StringComparison.OrdinalIgnoreCase))
                        previousHeading = left;
                    continue;
                }

                if (!sawHeader || !bold || left.Length is < 1 or > 140 || value.Length == 0)
                {
                    if (results.Count > 0 && results[^1].Page == pageNumber &&
                        results[^1].Reference.Length == 0 &&
                        left.StartsWith("Reference range:", StringComparison.OrdinalIgnoreCase))
                    {
                        // Quest prints some calculated results' ranges in a left-aligned line below the result.
                        var (range, unit) = SplitReference(left);
                        results[^1] = results[^1] with
                        {
                            Reference = range,
                            Unit = results[^1].Unit.Length == 0 ? unit : results[^1].Unit
                        };
                    }
                    continue;
                }

                // Result values are right-aligned, unlike comment text spanning the table.
                var rightEdge = row.Where(letter => X(letter) is >= 279 and < 363 &&
                    !string.IsNullOrWhiteSpace(letter.Value) && X(letter) + Width(letter) < 364)
                    .Max(letter => X(letter) + Width(letter));
                if (rightEdge is < 350 or > 362 || left.Equals("COMMENT", StringComparison.OrdinalIgnoreCase))
                    continue;

                var match = ValuePattern().Match(value);
                var comparator = match.Groups["operator"].Value;
                decimal? number = null;
                var flag = match.Groups["flag"].Value.ToUpperInvariant();
                if (match.Success && decimal.TryParse(match.Groups["number"].Value, NumberStyles.Number,
                        CultureInfo.InvariantCulture, out var parsed))
                    number = parsed;
                else if (value.Any(char.IsLetter))
                {
                    var flaggedText = QualitativeFlag().Match(value);
                    if (flaggedText.Success)
                    {
                        value = flaggedText.Groups["value"].Value;
                        flag = flaggedText.Groups["flag"].Value.ToUpperInvariant();
                    }
                }
                else
                    throw new ReportFormatException($"A result on page {pageNumber} could not be read reliably.");

                if (number.HasValue && flag.Length > 0)
                    value = value[..^flag.Length].TrimEnd();

                var (rangeText, units) = SplitReference(reference);
                if (value.Length > 180 || rangeText.Length > 300 || units.Length > 100)
                    throw new ReportFormatException($"A result on page {pageNumber} exceeded the supported field length.");
                results.Add(new(panel.Length == 0 ? "Other tests" : panel, left, value, number,
                    comparator, units, rangeText, flag, pageNumber));
                previousHeading = "";
            }
        }
        return results;
    }

    internal static (string Range, string Unit) SplitReference(string text)
    {
        const string prefix = "Reference Range:";
        if (!text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            return ("", text);

        var body = text[prefix.Length..].Trim();
        var match = ReferencePattern().Match(body);
        if (match.Success)
        {
            var unit = match.Groups["unit"].Value;
            return (match.Groups["range"].Value, unit);
        }
        if (body.StartsWith("Reference Range ", StringComparison.OrdinalIgnoreCase) &&
            body.IndexOf(" Not established", StringComparison.OrdinalIgnoreCase) is var at && at >= 16)
            return (body, body[16..at].Trim());
        return (body, "");
    }

    private static string ReadField(string text, string label)
        => Regex.Match(text, $@"\b{Regex.Escape(label)}\s*:\s*([^\s:]+)", RegexOptions.IgnoreCase).Groups[1].Value;

    private static DateOnly? ReadDate(string text, string label)
        => DateOnly.TryParseExact(ReadField(text, label), ["M/d/yyyy", "yyyy-MM-dd"],
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) ? date : null;

    // The portal report uses bottom-up PDF coordinates with fixed table columns.
    private static IEnumerable<List<Letter>> Rows(Page page)
    {
        var rows = new List<(double Y, List<Letter> Letters)>();
        foreach (var letter in page.Letters.Where(letter => !string.IsNullOrWhiteSpace(letter.Value))
                     .OrderByDescending(letter => letter.StartBaseLine.Y))
        {
            if (rows.Count == 0 || rows[^1].Y - letter.StartBaseLine.Y > 3.4)
                rows.Add((letter.StartBaseLine.Y, []));
            rows[^1].Letters.Add(letter);
        }
        return rows.Select(row => row.Letters);
    }

    private static string ReadText(IEnumerable<Letter> row, double start, double end)
    {
        var text = new StringBuilder();
        var previousEnd = start;
        foreach (var letter in row.Where(letter => X(letter) >= start && X(letter) < end).OrderBy(X))
        {
            if (text.Length > 0 && X(letter) - previousEnd > 1.18)
                text.Append(' ');
            text.Append(letter.Value);
            previousEnd = X(letter) + Width(letter);
        }
        return text.ToString().Trim();
    }

    private static double X(Letter letter) => letter.StartBaseLine.X;
    private static double Width(Letter letter) => letter.EndBaseLine.X - letter.StartBaseLine.X;

    [GeneratedRegex(@"^(?<operator><=|>=|<|>|≤|≥)?\s*(?<number>-?(?:[\d,]+(?:\.\d+)?|\.\d+))(?:\s*(?<flag>HH|LL|H|L|A))?$", RegexOptions.IgnoreCase)]
    private static partial Regex ValuePattern();

    [GeneratedRegex(@"^(?<value>.+?)\s+(?<flag>HH|LL|H|L|A)$")]
    private static partial Regex QualitativeFlag();

    [GeneratedRegex(@"^(?<range>(?:(?:[<>]\s*(?:OR\s*=\s*)?|[≤≥=]\s*)?-?\d+(?:\.\d+)?(?:\s*[-–]\s*-?\d+(?:\.\d+)?)?))(?:\s*(?<unit>[^0-9\s].*))?$", RegexOptions.IgnoreCase)]
    private static partial Regex ReferencePattern();
}
