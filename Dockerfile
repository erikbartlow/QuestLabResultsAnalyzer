FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/QuestLabs/QuestLabs.csproj src/QuestLabs/
RUN dotnet restore src/QuestLabs/QuestLabs.csproj
COPY src/QuestLabs/ src/QuestLabs/
RUN dotnet publish src/QuestLabs/QuestLabs.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /app ./
ENV ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "QuestLabs.dll"]
