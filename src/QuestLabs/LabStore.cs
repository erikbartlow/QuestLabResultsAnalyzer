using CodedThought.Core.Configuration;
using CodedThought.Core.Data.MySql;
using MySqlConnector;

namespace QuestLabs;

internal sealed class LabStore(string connectionString)
{
    private async Task<MySqlConnection> OpenAsync()
    {
        // The Core provider holds mutable connection state. Give each operation its own instance.
        var provider = new MySqlDatabaseObject();
        var settings = new ConnectionSetting
        {
            Name = "QuestLabs",
            ProviderType = "MySql",
            Primary = true,
            ConnectionString = connectionString
        };
        provider.SetDatabaseObjectProperties(settings, settings.ConnectionString, "");
        try
        {
            await provider.TestConnectionAsync();
            return (MySqlConnection)provider.Connection;
        }
        catch
        {
            if (provider.Connection is MySqlConnection connection)
                await connection.DisposeAsync();
            throw;
        }
    }

    public async Task CheckAsync(CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT slot, (SELECT id FROM lab_reports LIMIT 1), (SELECT report_id FROM lab_results LIMIT 1)
            FROM workspace_patient
            WHERE slot = 1
            """;
        if (await command.ExecuteScalarAsync(cancellationToken) is null or DBNull)
            throw new InvalidOperationException("The lab schema has not been initialized.");
    }

    public async Task<(long Id, bool Duplicate)> SaveAsync(ParsedReport parsed, CancellationToken cancellationToken)
    {
        var report = parsed.Report;
        await using var connection = await OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = "SELECT patient_key FROM workspace_patient WHERE slot = 1 FOR UPDATE";
        var patient = await command.ExecuteScalarAsync(cancellationToken);
        if (patient is null)
            throw new InvalidOperationException("The workspace patient row is missing.");
        if (patient is byte[] patientKey && !patientKey.AsSpan().SequenceEqual(parsed.PatientKey))
            throw new PatientMismatchException();
        if (patient is DBNull)
        {
            command.CommandText = "UPDATE workspace_patient SET patient_key = @patient WHERE slot = 1";
            command.Parameters.AddWithValue("@patient", parsed.PatientKey);
            await command.ExecuteNonQueryAsync(cancellationToken);
        }

        command.Parameters.Clear();
        command.Parameters.AddWithValue("@document", parsed.DocumentKey);
        command.CommandText = "SELECT id FROM lab_reports WHERE document_key = @document";
        if (await command.ExecuteScalarAsync(cancellationToken) is long existingId)
        {
            await transaction.CommitAsync(cancellationToken);
            return (existingId, true);
        }

        command.CommandText = """
            INSERT INTO lab_reports (document_key, collected, reported, fasting)
            VALUES (@document, @collected, @reported, @fasting)
            """;
        command.Parameters.AddWithValue("@collected", report.Collected);
        command.Parameters.AddWithValue("@reported", report.Reported);
        command.Parameters.AddWithValue("@fasting", report.Fasting);
        await command.ExecuteNonQueryAsync(cancellationToken);
        var id = command.LastInsertedId;

        command.Parameters.Clear();
        command.CommandText = """
            INSERT INTO lab_results (report_id, position, panel, analyte, result_text, numeric_value,
                comparator, unit, reference_text, flag, source_page)
            VALUES (@id, @position, @panel, @analyte, @value, @number, @comparator, @unit, @reference, @flag, @page)
            """;
        command.Parameters.AddWithValue("@id", id);
        var position = command.Parameters.Add("@position", MySqlDbType.UInt16);
        var panel = command.Parameters.Add("@panel", MySqlDbType.VarChar);
        var analyte = command.Parameters.Add("@analyte", MySqlDbType.VarChar);
        var value = command.Parameters.Add("@value", MySqlDbType.VarChar);
        var number = command.Parameters.Add("@number", MySqlDbType.Decimal);
        var comparator = command.Parameters.Add("@comparator", MySqlDbType.VarChar);
        var unit = command.Parameters.Add("@unit", MySqlDbType.VarChar);
        var reference = command.Parameters.Add("@reference", MySqlDbType.VarChar);
        var flag = command.Parameters.Add("@flag", MySqlDbType.VarChar);
        var page = command.Parameters.Add("@page", MySqlDbType.UInt16);
        for (var i = 0; i < report.Results.Count; i++)
        {
            var result = report.Results[i];
            position.Value = i;
            panel.Value = result.Panel;
            analyte.Value = result.Name;
            value.Value = result.Value;
            number.Value = result.Number;
            comparator.Value = result.Comparator;
            unit.Value = result.Unit;
            reference.Value = result.Reference;
            flag.Value = result.Flag;
            page.Value = result.Page;
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        return (id, false);
    }

    public async Task<IReadOnlyList<LabReport>> ListAsync(CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT r.id, r.collected, r.reported, r.fasting, a.panel, a.analyte, a.result_text,
                a.numeric_value, a.comparator, a.unit, a.reference_text, a.flag, a.source_page
            FROM lab_reports r JOIN lab_results a ON a.report_id = r.id
            ORDER BY r.collected DESC, r.id DESC, a.position
            """;
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var reports = new List<LabReport>();
        List<LabResult> results = [];
        long previousId = 0;
        while (await reader.ReadAsync(cancellationToken))
        {
            var id = reader.GetInt64(0);
            if (id != previousId)
            {
                results = [];
                reports.Add(new(id, reader.GetDateOnly(1), reader.IsDBNull(2) ? null : reader.GetDateOnly(2),
                    reader.GetString(3), results));
                previousId = id;
            }
            var unit = reader.GetString(9);
            var reference = reader.GetString(10);
            // Older imports could clip the first letter of this label at the column boundary.
            if (reference.Length == 0 && unit.StartsWith("eference Range:", StringComparison.OrdinalIgnoreCase))
                (reference, unit) = QuestPdfReader.SplitReference("R" + unit);
            results.Add(new(reader.GetString(4), reader.GetString(5), reader.GetString(6),
                reader.IsDBNull(7) ? null : reader.GetDecimal(7), reader.GetString(8),
                unit, reference, reader.GetString(11), reader.GetInt32(12)));
        }
        return reports;
    }
}
