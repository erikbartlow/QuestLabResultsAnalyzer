namespace QuestLabs;

public sealed record LabResult(
    string Panel, string Name, string Value, decimal? Number, string Comparator,
    string Unit, string Reference, string Flag, int Page);

public sealed record LabReport(
    long Id, DateOnly Collected, DateOnly? Reported, string Fasting, IReadOnlyList<LabResult> Results);

internal sealed record ParsedReport(
    LabReport Report, byte[] PatientKey, byte[] DocumentKey);

internal sealed class ReportFormatException(string message) : Exception(message);
internal sealed class PatientMismatchException()
    : Exception("This result belongs to a different patient than the reports in this workspace.");
