# Quest Lab Results

Open [mylabresults.codedthought.info](https://mylabresults.codedthought.info) from the LAN. The workspace uses CodedThought's corporate palette and branding and runs on .NET 10 with the CodedThought.Core MySQL provider.

From this workspace, copy the owner password to your clipboard with PowerShell and paste it on the sign-in page.

~~~powershell
.\deploy\Copy-WorkspacePassword.ps1
~~~

Use **Import a Quest report** to upload a text-based Quest Diagnostics patient-results PDF up to 10 MB and 40 pages. **Reports** shows measurements, printed units and reference ranges, Quest flags, and source page numbers. **Trends** stacks graphs for all tests on a separate page. Select a test in a report to jump to its graph. Each graph groups matching test names and units and labels every measurement's collection date on the horizontal axis. Hover over or tap a point for its result, Quest flag and range, previous comparable result, and other results in its panel. With a point focused, use the arrow keys to move between points. Compare the extracted rows with the original report when reviewing results.

On **Trends**, shading shows the numeric reference range Quest printed for each measurement. When a report provides no numeric limits, that date has no shading. Use the info icon on a graph to open a panel or test summary with its Quest Diagnostics source.

The application serves a single patient workspace. It processes uploaded PDFs in memory and persists extracted results and report dates in the dedicated Jarvis MySQL schema. It uses a document digest to detect repeat uploads and a keyed patient fingerprint to keep reports for different patients from mixing. The source folder, original PDFs, patient names, dates of birth, and raw patient IDs are outside the repository, build context, and published application.

## Operations

- **Hosting** runs on Jarvis's ARM64 node in the Chorli K3s cluster in the `quest-labs` namespace. The HTTPS service uses Jarvis's private LAN address, preserves the connecting IP, and restricts access to the local subnet. Cert-manager renews the Let's Encrypt certificate using Cloudflare DNS validation.
- **Configuration** lives in the `quest-labs-config` Kubernetes Secret. It contains `Owner__Password`, `Owner__PatientKey`, and `ConnectionStrings__QuestLabs`. Preserve `Owner__PatientKey` with the database. The PVC stores ASP.NET Core session protection keys.
- **MySQL** uses the `quest_labs` schema and the tables in `deploy/schema.sql`. The runtime user has scoped read/write grants on those tables. The client verifies TLS against the Jarvis MySQL CA mounted from `quest-labs-mysql-ca`. Include this schema in any backups you keep for the workspace.
- **Releases** are built from a committed revision on Jarvis. The deploy script imports the ARM64 image into Jarvis's K3s container runtime and waits for readiness. GitHub Actions independently checks the source build and Dockerfile.

~~~powershell
.\deploy\Deploy-Jarvis.ps1
.\deploy\Deploy-Jarvis.ps1 -Revision <commit>
~~~

For local development, supply a disposable MySQL database initialized with `deploy/schema.sql`, set `ConnectionStrings__QuestLabs`, `Owner__Password` (24 or more characters), `Owner__PatientKey` (32 or more characters), and `ASPNETCORE_ENVIRONMENT=Development` in your shell, then run `dotnet run --project src/QuestLabs`.
