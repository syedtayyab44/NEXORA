import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

type JsonRecord = Record<string, unknown>;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!(init?.body instanceof FormData)) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, credentials: "include", headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "Request failed." })) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function State({ loading, error, empty, children }: {
  loading?: boolean;
  error?: Error | null;
  empty?: boolean;
  children?: React.ReactNode;
}) {
  if (loading) return <div className="module-empty">Loading…</div>;
  if (error) return <div className="module-empty error-text" role="alert">{error.message}</div>;
  if (empty) return <div className="module-empty">Nothing here yet.</div>;
  return <>{children}</>;
}

function Phase4Page({ page, canWrite }: { page: "Dev Studio" | "Infra" | "Notifications" | "Media" | "Security" | "Devices"; canWrite: boolean }) {
  if (page === "Dev Studio") return <DevStudioPage canWrite={canWrite} />;
  if (page === "Infra") return <InfraPage canWrite={canWrite} />;
  if (page === "Notifications") return <NotificationsPage canWrite={canWrite} />;
  if (page === "Media") return <MediaPage canWrite={canWrite} />;
  if (page === "Security") return <SecurityPage canWrite={canWrite} />;
  return <DevicesPage canWrite={canWrite} />;
}

function DevStudioPage({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editingCollectionId, setEditingCollectionId] = useState("");
  const [environmentName, setEnvironmentName] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [editingEnvironmentId, setEditingEnvironmentId] = useState("");
  const [editingRequestId, setEditingRequestId] = useState("");
  const [variableName, setVariableName] = useState("");
  const [variableValue, setVariableValue] = useState("");
  const [variableSecret, setVariableSecret] = useState(false);
  const [requestName, setRequestName] = useState("New request");
  const [method, setMethod] = useState("GET");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("{}");
  const [params, setParams] = useState("{}");
  const [body, setBody] = useState("");
  const [allowLocal, setAllowLocal] = useState(false);
  const [collectionId, setCollectionId] = useState("");
  const [curlInput, setCurlInput] = useState("");
  const [snippetQuery, setSnippetQuery] = useState("");
  const [snippetTitle, setSnippetTitle] = useState("");
  const [snippetLanguage, setSnippetLanguage] = useState("typescript");
  const [snippetCode, setSnippetCode] = useState("");
  const [snippetTags, setSnippetTags] = useState("");
  const [editingSnippetId, setEditingSnippetId] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const collections = useQuery({ queryKey: ["dev", "collections"], queryFn: () => request<Array<JsonRecord>>("/api/dev-studio/collections") });
  const environments = useQuery({ queryKey: ["dev", "environments"], queryFn: () => request<Array<JsonRecord>>("/api/dev-studio/environments") });
  const savedRequests = useQuery({ queryKey: ["dev", "requests"], queryFn: () => request<Array<JsonRecord>>("/api/dev-studio/requests") });
  const variables = useQuery({
    queryKey: ["dev", "variables", environmentId],
    queryFn: () => request<Array<JsonRecord>>(`/api/dev-studio/environments/${environmentId}/variables`),
    enabled: Boolean(environmentId)
  });
  const snippets = useQuery({
    queryKey: ["dev", "snippets", snippetQuery],
    queryFn: () => request<Array<JsonRecord>>(`/api/dev-studio/snippets?q=${encodeURIComponent(snippetQuery)}`)
  });
  const createCollection = useMutation({
    mutationFn: () => request(`/api/dev-studio/collections${editingCollectionId ? `/${editingCollectionId}` : ""}`, {
      method: editingCollectionId ? "PATCH" : "POST", body: JSON.stringify({ name, description })
    }),
    onSuccess: () => { setName(""); setDescription(""); setEditingCollectionId(""); queryClient.invalidateQueries({ queryKey: ["dev", "collections"] }); }
  });
  const deleteCollection = useMutation({
    mutationFn: (id: string) => request(`/api/dev-studio/collections/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dev", "collections"] })
  });
  const createEnvironment = useMutation({
    mutationFn: () => request<JsonRecord>(`/api/dev-studio/environments${editingEnvironmentId ? `/${editingEnvironmentId}` : ""}`, {
      method: editingEnvironmentId ? "PATCH" : "POST", body: JSON.stringify({ name: environmentName })
    }),
    onSuccess: (result) => { setEnvironmentName(""); setEnvironmentId(String(result.id)); setEditingEnvironmentId(""); queryClient.invalidateQueries({ queryKey: ["dev", "environments"] }); }
  });
  const deleteEnvironment = useMutation({
    mutationFn: (id: string) => request(`/api/dev-studio/environments/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dev", "environments"] })
  });
  const deleteVariable = useMutation({
    mutationFn: (name: string) => request(`/api/dev-studio/environments/${environmentId}/variables/${encodeURIComponent(name)}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dev", "variables", environmentId] })
  });
  const saveVariable = useMutation({
    mutationFn: () => request(`/api/dev-studio/environments/${environmentId}/variables`, {
      method: "PUT", body: JSON.stringify({ name: variableName, value: variableValue, secret: variableSecret })
    }),
    onSuccess: () => {
      setVariableName(""); setVariableValue("");
      queryClient.invalidateQueries({ queryKey: ["dev", "variables", environmentId] });
    }
  });
  const run = useMutation({
    mutationFn: () => request<JsonRecord>("/api/dev-studio/run", {
      method: "POST",
      body: JSON.stringify({
        method, url, headers: JSON.parse(headers), params: JSON.parse(params), body,
        environmentId: environmentId || null, allowLocalTarget: allowLocal
      })
    })
  });
  const saveRequest = useMutation({
    mutationFn: () => request(`/api/dev-studio/requests${editingRequestId ? `/${editingRequestId}` : ""}`, {
      method: editingRequestId ? "PATCH" : "POST", body: JSON.stringify({
        collectionId: collectionId || null, environmentId: environmentId || null,
        name: requestName, method, url, headers: JSON.parse(headers), params: JSON.parse(params), body
      })
    }),
    onSuccess: () => { setEditingRequestId(""); queryClient.invalidateQueries({ queryKey: ["dev", "requests"] }); }
  });
  const deleteRequest = useMutation({
    mutationFn: (id: string) => request(`/api/dev-studio/requests/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dev", "requests"] })
  });
  const curlImport = useMutation({
    mutationFn: () => request<JsonRecord>("/api/dev-studio/curl/import", { method: "POST", body: JSON.stringify({ command: curlInput }) }),
    onSuccess: (result) => {
      setMethod(String(result.method)); setUrl(String(result.url)); setHeaders(JSON.stringify(result.headers, null, 2));
      setParams(JSON.stringify(result.params, null, 2)); setBody(String(result.body ?? ""));
    }
  });
  const curlExport = useMutation({
    mutationFn: () => request<{ command: string }>("/api/dev-studio/curl/export", {
      method: "POST", body: JSON.stringify({ method, url, headers: JSON.parse(headers), params: JSON.parse(params), body, environmentId: environmentId || null, allowLocalTarget: allowLocal })
    })
  });
  const createSnippet = useMutation({
    mutationFn: () => request(`/api/dev-studio/snippets${editingSnippetId ? `/${editingSnippetId}` : ""}`, {
      method: editingSnippetId ? "PATCH" : "POST",
      body: JSON.stringify({ title: snippetTitle, language: snippetLanguage, code: snippetCode, tags: snippetTags.split(",").map((tag) => tag.trim()).filter(Boolean) })
    }),
    onSuccess: () => {
      setSnippetTitle(""); setSnippetCode(""); setSnippetTags(""); setEditingSnippetId("");
      queryClient.invalidateQueries({ queryKey: ["dev", "snippets"] });
    }
  });
  const removeSnippet = useMutation({
    mutationFn: (id: string) => request(`/api/dev-studio/snippets/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dev", "snippets"] })
  });
  function loadSaved(item: JsonRecord) {
    setEditingRequestId(String(item.id));
    setRequestName(String(item.name)); setMethod(String(item.method)); setUrl(String(item.url));
    setHeaders(JSON.stringify(item.headers, null, 2)); setParams(JSON.stringify(item.params, null, 2));
    setBody(String(item.body ?? "")); setEnvironmentId(String(item.environmentId ?? ""));
    setCollectionId(String(item.collectionId ?? ""));
  }
  async function copySnippet(code: string) {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable.");
      await navigator.clipboard.writeText(code);
      setCopyMessage("Snippet copied to clipboard.");
    } catch {
      setCopyMessage("Clipboard access was denied or unavailable.");
    }
  }
  return <section className="module-page">
    <div className="eyebrow">DEV STUDIO</div><h1>API Lab & snippets</h1>
    <p className="muted-copy">Run bounded requests only to allowlisted hosts. Private targets need per-request consent and ORBITA_DEV_ALLOW_PRIVATE_TARGETS=true. Secret variables are encrypted at rest and masked in the UI; use them for credentials instead of saving secrets directly in headers.</p>
    <div className="module-form">
      <h2>Collections & environments</h2>
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); createCollection.mutate(); }}>
        <input required aria-label="Collection name" placeholder="Collection name" value={name} onChange={(event) => setName(event.target.value)} />
        <input aria-label="Collection description" placeholder="Description" value={description} onChange={(event) => setDescription(event.target.value)} />
        <button className="secondary-button" disabled={createCollection.isPending}>{editingCollectionId ? "Update collection" : "Save collection"}</button>
      </form>}
      {createCollection.error && <p className="form-error">{createCollection.error.message}</p>}
      {deleteCollection.error && <p className="form-error">{deleteCollection.error.message}</p>}
      {deleteCollection.isSuccess && <p className="success-text">Collection deletion is waiting in Needs You.</p>}
      <State loading={collections.isLoading} error={collections.error as Error | null} empty={!collections.data?.length}>
        <div className="module-records">{collections.data?.map((item) => <article className="module-record" key={String(item.id)}><div className="record-copy"><strong>{String(item.name)}</strong><p>{String(item.description)}</p></div>{canWrite && <div className="record-meta"><button className="secondary-button" onClick={() => { setEditingCollectionId(String(item.id)); setName(String(item.name)); setDescription(String(item.description)); }}>Edit</button><button className="secondary-button" onClick={() => deleteCollection.mutate(String(item.id))}>Request deletion</button></div>}</article>)}</div>
      </State>
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); createEnvironment.mutate(); }}>
        <input required aria-label="Environment name" placeholder="Environment name" value={environmentName} onChange={(event) => setEnvironmentName(event.target.value)} />
        <button className="secondary-button" disabled={createEnvironment.isPending}>{editingEnvironmentId ? "Update environment" : "Add environment"}</button>
      </form>}
      {createEnvironment.error && <p className="form-error">{createEnvironment.error.message}</p>}
      {deleteEnvironment.error && <p className="form-error">{deleteEnvironment.error.message}</p>}
      {deleteEnvironment.isSuccess && <p className="success-text">Environment deletion is waiting in Needs You.</p>}
      <State loading={environments.isLoading} error={environments.error as Error | null} empty={!environments.data?.length}>
        <div className="module-records">{environments.data?.map((item) => <article className="module-record" key={String(item.id)}><div className="record-copy"><strong>{String(item.name)}</strong><p>{String(item.variableCount)} variables</p></div>{canWrite && <div className="record-meta"><button className="secondary-button" onClick={() => { setEditingEnvironmentId(String(item.id)); setEnvironmentName(String(item.name)); setEnvironmentId(String(item.id)); }}>Edit</button><button className="secondary-button" onClick={() => deleteEnvironment.mutate(String(item.id))}>Request deletion</button></div>}</article>)}</div>
      </State>
      <label>Active environment<select value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)}>
        <option value="">No environment</option>{environments.data?.map((item) => <option key={String(item.id)} value={String(item.id)}>{String(item.name)}</option>)}
      </select></label>
      {environmentId && <><State loading={variables.isLoading} error={variables.error as Error | null} empty={!variables.data?.length}>
        <ul className="suppression-list">{variables.data?.map((item) => <li key={String(item.id)}><strong>{String(item.name)}</strong><span>{item.secret ? item.hasValue ? "Secret set (masked)" : "Secret empty" : String(item.value)}</span>{canWrite && <button className="secondary-button" onClick={() => deleteVariable.mutate(String(item.name))}>Request deletion</button>}</li>)}</ul>
      </State>
      {deleteVariable.error && <p className="form-error">{deleteVariable.error.message}</p>}
      {deleteVariable.isSuccess && <p className="success-text">Variable deletion is waiting in Needs You.</p>}
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); saveVariable.mutate(); }}>
        <input required aria-label="Variable name" placeholder="VARIABLE_NAME" value={variableName} onChange={(event) => setVariableName(event.target.value)} />
        <input required aria-label="Variable value" type={variableSecret ? "password" : "text"} placeholder="Value" value={variableValue} onChange={(event) => setVariableValue(event.target.value)} />
        <label className="inline-check"><input type="checkbox" checked={variableSecret} onChange={(event) => setVariableSecret(event.target.checked)} /> Secret</label>
        <button className="secondary-button" disabled={saveVariable.isPending}>Save variable</button>
      </form>}
      {saveVariable.error && <p className="form-error">{saveVariable.error.message}</p>}
      {saveVariable.isSuccess && <p className="success-text" role="status">Environment variable saved.</p>}</>}
    </div>
    <div className="module-form">
      <h2>HTTP request runner</h2>
      <State loading={savedRequests.isLoading} error={savedRequests.error as Error | null} empty={!savedRequests.data?.length}>
        <div className="module-records">{savedRequests.data?.map((item) => <article className="module-record" key={String(item.id)}><button className="secondary-button" onClick={() => loadSaved(item)}>{String(item.name)}</button>{canWrite && <button className="secondary-button" onClick={() => deleteRequest.mutate(String(item.id))}>Request deletion</button>}</article>)}</div>
      </State>
      <form className="module-fields" onSubmit={(event) => { event.preventDefault(); run.mutate(); }}>
        <label>Request name<input value={requestName} onChange={(event) => setRequestName(event.target.value)} /></label>
        <label>Method<select value={method} onChange={(event) => setMethod(event.target.value)}>{["GET", "POST", "PUT", "PATCH", "DELETE"].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label className="full-field">URL<input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://allowed.example/api" required /></label>
        <label>Headers (JSON)<textarea rows={3} value={headers} onChange={(event) => setHeaders(event.target.value)} /></label>
        <label>Query params (JSON)<textarea rows={3} value={params} onChange={(event) => setParams(event.target.value)} /></label>
        <label className="full-field">Body<textarea rows={4} value={body} onChange={(event) => setBody(event.target.value)} /></label>
        <label>Collection<select value={collectionId} onChange={(event) => setCollectionId(event.target.value)}><option value="">No collection</option>{collections.data?.map((item) => <option key={String(item.id)} value={String(item.id)}>{String(item.name)}</option>)}</select></label>
        <label className="inline-check"><input type="checkbox" checked={allowLocal} onChange={(event) => setAllowLocal(event.target.checked)} /> Allow local target (also needs server flag)</label>
      </form>
      {run.error && <p className="form-error" role="alert">{run.error.message}</p>}
      {run.data && <div className="pdf-result"><strong>HTTP {String(run.data.status)} · {String(run.data.timingMs)} ms</strong><pre>{JSON.stringify(run.data, null, 2)}</pre></div>}
      {curlImport.error && <p className="form-error">{curlImport.error.message}</p>}
      {curlExport.error && <p className="form-error">{curlExport.error.message}</p>}
      {curlExport.data && <pre className="brag-output">{curlExport.data.command}</pre>}
      {canWrite && <div className="inline-fields">
        <button className="primary-button" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? "Sending…" : "Run request"}</button>
        <button className="secondary-button" disabled={saveRequest.isPending} onClick={() => saveRequest.mutate()}>Save request</button>
        <button className="secondary-button" disabled={curlExport.isPending} onClick={() => curlExport.mutate()}>Export cURL</button>
      </div>}
      {saveRequest.error && <p className="form-error">{saveRequest.error.message}</p>}
      {saveRequest.isSuccess && <p className="success-text" role="status">{editingRequestId ? "Request updated." : "Request saved."}</p>}
      {deleteRequest.error && <p className="form-error">{deleteRequest.error.message}</p>}
      {deleteRequest.isSuccess && <p className="success-text">Request deletion is waiting in Needs You.</p>}
      <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); curlImport.mutate(); }}>
        <input aria-label="cURL command" placeholder="Paste cURL command to import" value={curlInput} onChange={(event) => setCurlInput(event.target.value)} />
        <button className="secondary-button" disabled={curlImport.isPending}>Import cURL</button>
      </form>
    </div>
    <div className="module-form">
      <h2>Code & config snippets</h2>
      <input aria-label="Search snippets" placeholder="Search title, language, code, or tags" value={snippetQuery} onChange={(event) => setSnippetQuery(event.target.value)} />
      {canWrite && <form className="module-fields" onSubmit={(event) => { event.preventDefault(); createSnippet.mutate(); }}>
        <label>Title<input required value={snippetTitle} onChange={(event) => setSnippetTitle(event.target.value)} /></label>
        <label>Language tag<input required value={snippetLanguage} onChange={(event) => setSnippetLanguage(event.target.value)} /></label>
        <label>Tags<input value={snippetTags} onChange={(event) => setSnippetTags(event.target.value)} /></label>
        <label className="full-field">Code<textarea required rows={5} value={snippetCode} onChange={(event) => setSnippetCode(event.target.value)} /></label>
        <button className="secondary-button" disabled={createSnippet.isPending}>{editingSnippetId ? "Update snippet" : "Save snippet"}</button>
      </form>}
      {createSnippet.error && <p className="form-error">{createSnippet.error.message}</p>}
      {copyMessage && <p className="success-text" role="status">{copyMessage}</p>}
      <State loading={snippets.isLoading} error={snippets.error as Error | null} empty={!snippets.data?.length}>
        <div className="module-records">{snippets.data?.map((item) => <article className="module-record" key={String(item.id)}>
          <div className="record-copy"><strong>{String(item.title)}</strong><p>{String(item.language)} · {Array.isArray(item.tags) ? item.tags.join(", ") : ""}</p><pre className="brag-output">{String(item.code)}</pre></div>
          <div className="record-meta"><button className="secondary-button" onClick={() => { void copySnippet(String(item.code)); }}>Copy</button>
            {canWrite && <button className="secondary-button" onClick={() => {
              setEditingSnippetId(String(item.id)); setSnippetTitle(String(item.title)); setSnippetLanguage(String(item.language));
              setSnippetCode(String(item.code)); setSnippetTags(Array.isArray(item.tags) ? item.tags.join(", ") : "");
            }}>Edit</button>}
            {canWrite && <button className="secondary-button" disabled={removeSnippet.isPending} onClick={() => removeSnippet.mutate(String(item.id))}>Request deletion</button>}</div>
        </article>)}</div>
      </State>
      {removeSnippet.error && <p className="form-error">{removeSnippet.error.message}</p>}
      {removeSnippet.isSuccess && <p className="success-text" role="status">Deletion request is waiting in Needs You for approval.</p>}
    </div>
  </section>;
}

function InfraPage({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [allowLocal, setAllowLocal] = useState(false);
  const [editingEndpointId, setEditingEndpointId] = useState("");
  const [tested, setTested] = useState("");
  const [historyEndpointId, setHistoryEndpointId] = useState("");
  const metrics = useQuery({ queryKey: ["infra", "metrics"], queryFn: () => request<JsonRecord>("/api/infra/metrics"), refetchInterval: 30000 });
  const endpoints = useQuery({ queryKey: ["infra", "endpoints"], queryFn: () => request<Array<JsonRecord>>("/api/infra/endpoints") });
  const providers = useQuery({ queryKey: ["runtime", "providers"], queryFn: () => request<Array<JsonRecord>>("/api/runtime/providers") });
  const endpointHistory = useQuery({
    queryKey: ["infra", "endpoint-history", historyEndpointId],
    queryFn: () => request<Array<JsonRecord>>(`/api/infra/endpoints/${historyEndpointId}/history`),
    enabled: Boolean(historyEndpointId)
  });
  const create = useMutation({
    mutationFn: () => request(`/api/infra/endpoints${editingEndpointId ? `/${editingEndpointId}` : ""}`, {
      method: editingEndpointId ? "PATCH" : "POST", body: JSON.stringify({ name, url, allowLocal })
    }),
    onSuccess: () => { setName(""); setUrl(""); setEditingEndpointId(""); client.invalidateQueries({ queryKey: ["infra", "endpoints"] }); }
  });
  const check = useMutation({
    mutationFn: (id: string) => request<JsonRecord>(`/api/infra/endpoints/${id}/check`, { method: "POST" }),
    onSuccess: (_data, id) => {
      setTested(id);
      client.invalidateQueries({ queryKey: ["infra", "endpoints"] });
      client.invalidateQueries({ queryKey: ["infra", "endpoint-history", id] });
    }
  });
  const testProvider = useMutation({
    mutationFn: (id: string) => request<JsonRecord>(`/api/runtime/providers/${id}/test`, { method: "POST" }),
    onSuccess: (result, id) => setTested(`${id}:${JSON.stringify(result)}`)
  });
  const remove = useMutation({
    mutationFn: (id: string) => request(`/api/infra/endpoints/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["infra", "endpoints"] })
  });
  const cpu = metrics.data?.cpu as JsonRecord | undefined;
  const memory = metrics.data?.memory as JsonRecord | undefined;
  const disk = metrics.data?.disk as JsonRecord | null | undefined;
  return <section className="module-page">
    <div className="eyebrow">INFRA & LOCAL RUNTIME</div><h1>Service monitor</h1>
    <p className="muted-copy">Manual checks only. Destinations must be explicitly allowlisted; private targets also require local consent and the server dev flag.</p>
    <div className="module-form"><h2>Host metrics</h2>
      <State loading={metrics.isLoading} error={metrics.error as Error | null}>
        <div className="module-records"><article className="module-record"><strong>CPU</strong><span>{String(cpu?.cores ?? "—")} cores · load {Array.isArray(cpu?.loadAverage) ? cpu.loadAverage.map((item) => Number(item).toFixed(2)).join(" / ") : "—"}</span></article>
          <article className="module-record"><strong>RAM</strong><span>{memory ? `${(Number(memory.usedBytes) / 1073741824).toFixed(2)} / ${(Number(memory.totalBytes) / 1073741824).toFixed(2)} GB used` : "—"}</span></article>
          <article className="module-record"><strong>Uptime</strong><span>{Math.floor(Number(metrics.data?.uptimeSeconds ?? 0) / 3600)} hours</span></article>
          <article className="module-record"><strong>Disk</strong><span>{disk ? `${(Number(disk.usedBytes) / 1073741824).toFixed(2)} / ${(Number(disk.totalBytes) / 1073741824).toFixed(2)} GB used` : String(metrics.data?.diskError ?? "Not available")}</span></article>
        </div>
      </State>
    </div>
    <div className="module-form"><h2>Local AI runtime</h2><p className="panel-state">Connection tests never download models. Check RAM and free disk space before configuring a local model.</p>
      <State loading={providers.isLoading} error={providers.error as Error | null} empty={!providers.data?.length}>
        <div className="module-records">{providers.data?.map((provider) => <article className="module-record" key={String(provider.id)}>
          <div className="record-copy"><strong>{String(provider.name)}</strong><p>{provider.configured ? `Configured · ${String(provider.endpoint)}` : "Not configured"}</p></div>
          {canWrite && <button className="secondary-button" disabled={!provider.configured || testProvider.isPending} onClick={() => testProvider.mutate(String(provider.id))}>Test connection</button>}
        </article>)}</div>
      </State>
      {testProvider.error && <p className="form-error">{testProvider.error.message}</p>}
      {tested.includes(":") && <p className="success-text" role="status">{tested}</p>}
      <p className="field-hint">Ollama: configure OLLAMA_BASE_URL. OpenAI-compatible: OPENAI_BASE_URL and OPENAI_API_KEY. Anthropic and Gemini use their respective API-key environment variables. No provider key is sent to the browser.</p>
    </div>
    <div className="module-form"><h2>Monitored endpoints</h2>
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
        <input required placeholder="Service name" value={name} onChange={(event) => setName(event.target.value)} />
        <input required placeholder="https://allowed.example/health" value={url} onChange={(event) => setUrl(event.target.value)} />
        <label className="inline-check"><input type="checkbox" checked={allowLocal} onChange={(event) => setAllowLocal(event.target.checked)} /> Local consent</label>
        <button className="secondary-button" disabled={create.isPending}>{editingEndpointId ? "Update endpoint" : "Add endpoint"}</button>
      </form>}
      {create.error && <p className="form-error">{create.error.message}</p>}
      <State loading={endpoints.isLoading} error={endpoints.error as Error | null} empty={!endpoints.data?.length}>
        <div className="module-records">{endpoints.data?.map((item) => <article className="module-record" key={String(item.id)}>
          <div className="record-copy"><strong>{String(item.name)}</strong><p>{String(item.url)}</p><small>{String(item.lastStatus ?? "Not checked")} · {String(item.lastLatencyMs ?? "—")} ms · {item.lastCheckedAt ? new Date(Number(item.lastCheckedAt)).toLocaleString() : "No history"}</small></div>
          <div className="record-meta"><button className="secondary-button" disabled={check.isPending} onClick={() => check.mutate(String(item.id))}>Check now</button><button className="secondary-button" onClick={() => setHistoryEndpointId(historyEndpointId === String(item.id) ? "" : String(item.id))}>History</button>{canWrite && <><button className="secondary-button" onClick={() => { setEditingEndpointId(String(item.id)); setName(String(item.name)); setUrl(String(item.url)); setAllowLocal(Boolean(item.allowLocal)); }}>Edit</button><button className="secondary-button" disabled={remove.isPending} onClick={() => remove.mutate(String(item.id))}>Request deletion</button></>}</div>
        </article>)}</div>
      </State>
      {check.error && <p className="form-error">{check.error.message}</p>}
      {tested && !tested.includes(":") && check.data && <p className="success-text" role="status">{tested}: HTTP {String(check.data.statusCode ?? "error")} · {String(check.data.latencyMs)} ms</p>}
      {remove.error && <p className="form-error">{remove.error.message}</p>}{remove.isSuccess && <p className="success-text" role="status">Deletion request is waiting in Needs You for approval.</p>}
      {historyEndpointId && <State loading={endpointHistory.isLoading} error={endpointHistory.error as Error | null} empty={!endpointHistory.data?.length}>
        <ul className="suppression-list">{endpointHistory.data?.map((check, index) => <li key={`${String(check.checkedAt)}-${index}`}><strong>{check.ok ? "Responded" : "Failed"} · HTTP {String(check.statusCode ?? "—")}</strong><span>{String(check.latencyMs)} ms · {new Date(Number(check.checkedAt)).toLocaleString()} {check.error ? `· ${String(check.error)}` : ""}</span></li>)}</ul>
      </State>}
    </div>
  </section>;
}

function NotificationsPage({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [token, setToken] = useState("");
  const [createdLabel, setCreatedLabel] = useState("");
  const [tokenCopyStatus, setTokenCopyStatus] = useState("");
  const [editingAppId, setEditingAppId] = useState("");
  const apps = useQuery({ queryKey: ["notifications", "apps"], queryFn: () => request<Array<JsonRecord>>("/api/notification-apps") });
  const history = useQuery({ queryKey: ["notifications", "history"], queryFn: () => request<Array<JsonRecord>>("/api/notifications") });
  const create = useMutation({
    mutationFn: () => request<JsonRecord>(`/api/notification-apps${editingAppId ? `/${editingAppId}` : ""}`, {
      method: editingAppId ? "PATCH" : "POST", body: JSON.stringify({ name })
    }),
    onSuccess: (result) => {
      setName(""); setTokenCopyStatus(""); setEditingAppId("");
      if (result.token) { setToken(String(result.token)); setCreatedLabel(String(result.name)); }
      else setToken("");
      client.invalidateQueries({ queryKey: ["notifications", "apps"] });
    }
  });
  const rotate = useMutation({
    mutationFn: (id: string) => request<JsonRecord>(`/api/notification-apps/${id}/rotate-token`, { method: "POST" }),
    onSuccess: (result) => { setTokenCopyStatus(""); setToken(String(result.token)); setCreatedLabel("Rotated notification token"); }
  });
  const webhook = useMutation({
    mutationFn: (id: string) => request<JsonRecord>(`/api/notification-apps/${id}/webhook-request`, { method: "POST", body: JSON.stringify({ url: webhookUrl }) }),
    onSuccess: () => { setWebhookUrl(""); client.invalidateQueries({ queryKey: ["workspace", "Needs You"] }); }
  });
  const remove = useMutation({
    mutationFn: (id: string) => request(`/api/notification-apps/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["notifications", "apps"] })
  });
  async function copyToken() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable.");
      await navigator.clipboard.writeText(token);
      setToken("");
      setTokenCopyStatus("Token copied and hidden.");
    } catch {
      setTokenCopyStatus("Clipboard access was denied or unavailable; copy the token manually before leaving this page.");
    }
  }
  return <section className="module-page">
    <div className="eyebrow">LOCAL NOTIFICATION HUB</div><h1>Notifications</h1>
    <p className="muted-copy">Create scoped app tokens for the CLI. Tokens are shown once and stored only as hashes. Webhook forwarding requires approval in Needs You and an allowlisted HTTPS host.</p>
    {canWrite && <form className="inline-fields module-form" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <input required placeholder="Notification app name" value={name} onChange={(event) => setName(event.target.value)} />
      <button className="primary-button" disabled={create.isPending}>{create.isPending ? "Saving…" : editingAppId ? "Update app" : "Create app token"}</button>
    </form>}
    {create.error && <p className="form-error">{create.error.message}</p>}
    {token && <div className="approval-caution"><strong>{createdLabel}</strong><code>{token}</code><span>Copy it now and store it as ORBITA_NOTIFY_TOKEN.</span><button className="secondary-button" onClick={() => { void copyToken(); }}>Copy token & hide</button></div>}
    {tokenCopyStatus && <p className={token ? "panel-state" : "success-text"} role="status">{tokenCopyStatus}</p>}
    <div className="module-form"><h2>Notification apps</h2>
      <State loading={apps.isLoading} error={apps.error as Error | null} empty={!apps.data?.length}>
        <div className="module-records">{apps.data?.map((item) => <article className="module-record" key={String(item.id)}>
          <div className="record-copy"><strong>{String(item.name)}</strong><p>{item.webhookEnabled ? `Forwarding enabled · ${String(item.webhookEndpoint)}` : "Local delivery only"}</p>
            {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); webhook.mutate(String(item.id)); }}>
              <input type="url" required placeholder="HTTPS webhook URL" value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} />
              <button className="secondary-button" disabled={webhook.isPending}>Request webhook approval</button>
            </form>}
          </div>
          {canWrite && <div className="record-meta"><button className="secondary-button" onClick={() => { setEditingAppId(String(item.id)); setName(String(item.name)); }}>Edit name</button><button className="secondary-button" onClick={() => rotate.mutate(String(item.id))}>Rotate token</button><button className="secondary-button" disabled={remove.isPending} onClick={() => remove.mutate(String(item.id))}>Request app deletion</button></div>}
        </article>)}</div>
      </State>
      {webhook.error && <p className="form-error">{webhook.error.message}</p>}{webhook.data && <p className="success-text">Webhook request is waiting in Needs You.</p>}
      {rotate.error && <p className="form-error">{rotate.error.message}</p>}{remove.error && <p className="form-error">{remove.error.message}</p>}
      {remove.isSuccess && <p className="success-text" role="status">App deletion request is waiting in Needs You for approval.</p>}
    </div>
    <div className="module-form"><h2>Delivery log</h2>
      <State loading={history.isLoading} error={history.error as Error | null} empty={!history.data?.length}>
        <div className="module-records">{history.data?.map((item) => <article className="module-record" key={String(item.id)}>
          <div className="record-copy"><strong>{String(item.title)}</strong><p>{String(item.message)}</p><small>{String(item.appName)} · priority {String(item.priority)} · {new Date(Number(item.createdAt)).toLocaleString()}</small></div>
          <span className="record-status">{String(item.deliveryStatus)}{item.statusCode ? ` · ${item.statusCode}` : ""}</span>
        </article>)}</div>
      </State>
    </div>
  </section>;
}

function MediaPage({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [fileId, setFileId] = useState("");
  const [title, setTitle] = useState("");
  const [altText, setAltText] = useState("");
  const [editingMediaId, setEditingMediaId] = useState("");
  const [sourceType, setSourceType] = useState("project");
  const [sourceId, setSourceId] = useState("");
  const [format, setFormat] = useState("html");
  const media = useQuery({ queryKey: ["media"], queryFn: () => request<Array<JsonRecord>>("/api/media") });
  const files = useQuery({ queryKey: ["files"], queryFn: () => request<Array<JsonRecord>>("/api/files") });
  const projects = useQuery({ queryKey: ["workspace", "Projects"], queryFn: () => request<Array<JsonRecord>>("/api/projects") });
  const brag = useQuery({ queryKey: ["brag"], queryFn: () => request<JsonRecord | null>("/api/brag") });
  const showcases = useQuery({ queryKey: ["showcases"], queryFn: () => request<Array<JsonRecord>>("/api/showcases") });
  const createMedia = useMutation({
    mutationFn: () => request(`/api/media${editingMediaId ? `/${editingMediaId}` : ""}`, {
      method: editingMediaId ? "PATCH" : "POST", body: JSON.stringify(editingMediaId ? { title, altText } : { fileId, title, altText })
    }),
    onSuccess: () => { setTitle(""); setAltText(""); setEditingMediaId(""); client.invalidateQueries({ queryKey: ["media"] }); }
  });
  const removeMedia = useMutation({
    mutationFn: (id: string) => request(`/api/media/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["media"] })
  });
  const createShowcase = useMutation({
    mutationFn: () => request<JsonRecord>("/api/showcases", { method: "POST", body: JSON.stringify({ sourceType, sourceId, format }) }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["showcases"] })
  });
  const removeShowcase = useMutation({
    mutationFn: (id: string) => request(`/api/showcases/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["showcases"] })
  });
  const mediaFiles = files.data?.filter((item) => /^(image|audio|video)\//.test(String(item.mimeType)) && !String(item.mimeType).includes("svg")) ?? [];
  const sourceOptions = sourceType === "project" ? projects.data ?? [] : brag.data ? [brag.data] : [];
  return <section className="module-page">
    <div className="eyebrow">MEDIA & SHOWCASE</div><h1>Media library</h1>
    <p className="muted-copy">Media remains in the local File Vault. Upload files in Files first; the streaming endpoint supports byte ranges and validates workspace paths.</p>
    {canWrite && <form className="module-fields module-form" onSubmit={(event: FormEvent) => { event.preventDefault(); createMedia.mutate(); }}>
      <label>Vault media file<select required value={fileId} onChange={(event) => setFileId(event.target.value)}><option value="">Select a file</option>{mediaFiles.map((file) => <option key={String(file.id)} value={String(file.id)}>{String(file.originalName)} · {String(file.mimeType)}</option>)}</select></label>
      <label>Title<input required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="full-field">Alt text<input value={altText} onChange={(event) => setAltText(event.target.value)} /></label>
      <button className="secondary-button" disabled={createMedia.isPending || (!editingMediaId && !fileId)}>{editingMediaId ? "Update media" : "Add to media library"}</button>
    </form>}
    {files.isLoading && <p className="panel-state">Loading Vault media…</p>}{files.error && <p className="form-error">{files.error.message}</p>}
    {createMedia.error && <p className="form-error">{createMedia.error.message}</p>}{createMedia.isSuccess && <p className="success-text">Media item saved.</p>}
    <State loading={media.isLoading} error={media.error as Error | null} empty={!media.data?.length}>
      <div className="module-records">{media.data?.map((item) => {
        const type = String(item.mimeType);
        const src = `/api/media/${String(item.id)}/stream`;
        return <article className="module-record" key={String(item.id)}>
          <div className="record-copy"><strong>{String(item.title)}</strong><p>{String(item.originalName)} · {type} · {Number(item.size).toLocaleString()} bytes</p>
            {type.startsWith("image/") ? <img className="media-preview" src={src} alt={String(item.altText)} />
              : type.startsWith("video/") ? <video className="media-preview" src={src} controls preload="metadata" />
                : <audio src={src} controls preload="metadata" />}
          </div>
          {canWrite && <div className="record-meta"><button className="secondary-button" onClick={() => { setEditingMediaId(String(item.id)); setFileId(String(item.fileId)); setTitle(String(item.title)); setAltText(String(item.altText)); }}>Edit</button><button className="secondary-button" disabled={removeMedia.isPending} onClick={() => removeMedia.mutate(String(item.id))}>Request removal</button></div>}
        </article>;
      })}</div>
    </State>
    {removeMedia.error && <p className="form-error">{removeMedia.error.message}</p>}
    {removeMedia.isSuccess && <p className="success-text" role="status">Media removal request is waiting in Needs You for approval.</p>}
    <div className="module-form"><h2>Launch showcase / portfolio card</h2>
      {sourceType === "project" && projects.isLoading && <p className="panel-state">Loading projects…</p>}
      {sourceType === "project" && projects.error && <p className="form-error" role="alert">{projects.error.message}</p>}
      {sourceType === "project" && projects.data?.length === 0 && <p className="panel-state">Create a project before generating a project showcase.</p>}
      {sourceType === "brag" && brag.isLoading && <p className="panel-state">Loading weekly brag report…</p>}
      {sourceType === "brag" && brag.error && <p className="form-error" role="alert">{brag.error.message}</p>}
      {sourceType === "brag" && !brag.isLoading && !brag.error && !brag.data && <p className="panel-state">Generate a weekly brag report before creating its showcase.</p>}
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); createShowcase.mutate(); }}>
        <select value={sourceType} onChange={(event) => { setSourceType(event.target.value); setSourceId(""); }}><option value="project">Project</option><option value="brag">Weekly brag</option></select>
        <select required value={sourceId} onChange={(event) => setSourceId(event.target.value)}><option value="">Select source</option>{sourceOptions.map((item) => <option key={String(item.id)} value={String(item.id)}>{String(item.name ?? item.weekStart ?? item.title ?? item.id)}</option>)}</select>
        <select value={format} onChange={(event) => setFormat(event.target.value)}><option value="html">Standalone HTML</option><option value="markdown">Markdown</option></select>
        <button className="primary-button" disabled={createShowcase.isPending || !sourceId}>Generate export</button>
      </form>}
      {createShowcase.error && <p className="form-error">{createShowcase.error.message}</p>}
      {createShowcase.data && <div className="success-text">Created <a href={`/api/showcases/${String(createShowcase.data.id)}/export`}>downloadable {String(createShowcase.data.format)} showcase</a>.</div>}
      <State loading={showcases.isLoading} error={showcases.error as Error | null} empty={!showcases.data?.length}>
        <ul className="suppression-list">{showcases.data?.map((item) => <li key={String(item.id)}><strong>{String(item.title)}</strong><span>{String(item.format)} · <a href={`/api/showcases/${String(item.id)}/export`}>Export</a></span>{canWrite && <button className="secondary-button" disabled={removeShowcase.isPending} onClick={() => removeShowcase.mutate(String(item.id))}>Request deletion</button>}</li>)}</ul>
      </State>
      {removeShowcase.error && <p className="form-error">{removeShowcase.error.message}</p>}
      {removeShowcase.isSuccess && <p className="success-text" role="status">Showcase deletion request is waiting in Needs You for approval.</p>}
    </div>
  </section>;
}

function SecurityPage({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [kind, setKind] = useState("ip");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [editingRuleId, setEditingRuleId] = useState("");
  const [exports, setExports] = useState<JsonRecord | null>(null);
  const scans = useQuery({ queryKey: ["security", "scans"], queryFn: () => request<Array<JsonRecord>>("/api/security/phishing-scans") });
  const rules = useQuery({ queryKey: ["security", "rules"], queryFn: () => request<Array<JsonRecord>>("/api/security/block-rules") });
  const scan = useMutation({
    mutationFn: () => request<JsonRecord>("/api/security/phishing-scans", { method: "POST", body: JSON.stringify({ text }) }),
    onSuccess: () => { setText(""); client.invalidateQueries({ queryKey: ["security", "scans"] }); }
  });
  const addRule = useMutation({
    mutationFn: () => request(`/api/security/block-rules${editingRuleId ? `/${editingRuleId}` : ""}`, {
      method: editingRuleId ? "PATCH" : "POST", body: JSON.stringify({ kind, value, reason, enabled: true })
    }),
    onSuccess: () => { setValue(""); setReason(""); setEditingRuleId(""); client.invalidateQueries({ queryKey: ["security", "rules"] }); }
  });
  const toggleRule = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => request(`/api/security/block-rules/${id}`, {
      method: "PATCH", body: JSON.stringify({ enabled })
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["security", "rules"] })
  });
  const removeRule = useMutation({
    mutationFn: (id: string) => request(`/api/security/block-rules/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["security", "rules"] })
  });
  const exportRules = useMutation({
    mutationFn: () => request<JsonRecord>("/api/security/block-rules/export"),
    onSuccess: setExports
  });
  const latest = scan.data as JsonRecord | undefined;
  return <section className="module-page">
    <div className="eyebrow">DEFENSIVE SECURITY</div><h1>Phishing & bot rules</h1>
    <p className="muted-copy">The analyzer is local and heuristic-based. It does not open links, generate phishing content, collect credentials, or inspect browser data.</p>
    {canWrite && <form className="module-form" onSubmit={(event) => { event.preventDefault(); scan.mutate(); }}>
      <label>Inspect submitted URL or message<textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} required maxLength={5000} placeholder="Paste a suspicious URL or message (up to 5,000 characters)." /></label>
      <button className="primary-button" disabled={scan.isPending}>{scan.isPending ? "Analyzing locally…" : "Analyze risk"}</button>
    </form>}
    {scan.error && <p className="form-error">{scan.error.message}</p>}
    {latest && <div className="approval-caution" role="status"><strong>Risk score {String(latest.riskScore)}/100</strong><span>{Array.isArray(latest.explanations) && latest.explanations.length ? latest.explanations.join(" ") : "No common indicators found."}</span></div>}
    <div className="module-form"><h2>Recent scan history</h2>
      <State loading={scans.isLoading} error={scans.error as Error | null} empty={!scans.data?.length}>
        <div className="module-records">{scans.data?.map((item) => <article className="module-record" key={String(item.id)}><div className="record-copy"><strong>{String(item.riskScore)}/100 risk</strong><p>{String(item.text)}</p><small>{Array.isArray(item.explanations) ? item.explanations.join(" ") : ""}</small></div></article>)}</div>
      </State>
    </div>
    <div className="module-form"><h2>IP / user-agent block rules</h2>
      {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); addRule.mutate(); }}>
        <select value={kind} onChange={(event) => setKind(event.target.value)}><option value="ip">IP / CIDR</option><option value="user_agent">User agent</option></select>
        <input required value={value} onChange={(event) => setValue(event.target.value)} placeholder={kind === "ip" ? "203.0.113.7 or 203.0.113.0/24" : "Suspicious crawler signature"} />
        <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason" />
        <button className="secondary-button" disabled={addRule.isPending}>{editingRuleId ? "Update rule" : "Add rule"}</button>
      </form>}
      {addRule.error && <p className="form-error">{addRule.error.message}</p>}
      <State loading={rules.isLoading} error={rules.error as Error | null} empty={!rules.data?.length}>
        <ul className="suppression-list">{rules.data?.map((item) => <li key={String(item.id)}><strong>{String(item.kind)}: {String(item.value)}</strong><span>{String(item.reason)} · {item.enabled ? "enabled" : "disabled"}</span>{canWrite && <div className="record-meta"><button className="secondary-button" onClick={() => { setEditingRuleId(String(item.id)); setKind(String(item.kind)); setValue(String(item.value)); setReason(String(item.reason)); }}>Edit</button><button className="secondary-button" onClick={() => toggleRule.mutate({ id: String(item.id), enabled: !Boolean(item.enabled) })}>{item.enabled ? "Disable" : "Enable"}</button><button className="secondary-button" disabled={removeRule.isPending} onClick={() => removeRule.mutate(String(item.id))}>Request deletion</button></div>}</li>)}</ul>
      </State>
      {removeRule.error && <p className="form-error">{removeRule.error.message}</p>}
      {removeRule.isSuccess && <p className="success-text" role="status">Rule deletion request is waiting in Needs You for approval.</p>}
      {toggleRule.error && <p className="form-error">{toggleRule.error.message}</p>}
      <button className="secondary-button" disabled={exportRules.isPending} onClick={() => exportRules.mutate()}>Export Nginx & Caddy snippets</button>
      {exportRules.error && <p className="form-error">{exportRules.error.message}</p>}
      {exports && <div className="module-fields"><label>Nginx<textarea readOnly rows={6} value={String(exports.nginx)} /></label><label>Caddy<textarea readOnly rows={6} value={String(exports.caddy)} /></label></div>}
    </div>
  </section>;
}

function DevicesPage({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [allowLocal, setAllowLocal] = useState(false);
  const [editingDeviceId, setEditingDeviceId] = useState("");
  const [historyDeviceId, setHistoryDeviceId] = useState("");
  const devices = useQuery({ queryKey: ["devices"], queryFn: () => request<Array<JsonRecord>>("/api/devices") });
  const history = useQuery({
    queryKey: ["devices", "history", historyDeviceId],
    queryFn: () => request<Array<JsonRecord>>(`/api/devices/${historyDeviceId}/history`),
    enabled: Boolean(historyDeviceId)
  });
  const create = useMutation({
    mutationFn: () => request(`/api/devices${editingDeviceId ? `/${editingDeviceId}` : ""}`, {
      method: editingDeviceId ? "PATCH" : "POST", body: JSON.stringify({ name, endpoint, allowLocal })
    }),
    onSuccess: () => { setName(""); setEndpoint(""); setEditingDeviceId(""); client.invalidateQueries({ queryKey: ["devices"] }); }
  });
  const check = useMutation({
    mutationFn: (id: string) => request<JsonRecord>(`/api/devices/${id}/check`, { method: "POST" }),
    onSuccess: (_data, id) => {
      client.invalidateQueries({ queryKey: ["devices"] });
      client.invalidateQueries({ queryKey: ["devices", "history", id] });
    }
  });
  const remove = useMutation({
    mutationFn: (id: string) => request(`/api/devices/${id}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["devices"] })
  });
  return <section className="module-page">
    <div className="eyebrow">DEVICE HEARTBEAT HUB</div><h1>Devices</h1>
    <p className="muted-copy">Register only devices you own or administer. Checks are manual, rate-limited by the API, and SSRF-guarded. LAN targets require the explicit consent checkbox and ORBITA_DEV_ALLOW_PRIVATE_TARGETS=true.</p>
    {canWrite && <form className="inline-fields module-form" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <input required placeholder="Device name" value={name} onChange={(event) => setName(event.target.value)} />
      <input required type="url" placeholder="https://device.example/health" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} />
      <label className="inline-check"><input type="checkbox" checked={allowLocal} onChange={(event) => setAllowLocal(event.target.checked)} /> I approve local target checks</label>
      <button className="primary-button" disabled={create.isPending}>{editingDeviceId ? "Update device" : "Register device"}</button>
    </form>}
    {create.error && <p className="form-error">{create.error.message}</p>}
    <State loading={devices.isLoading} error={devices.error as Error | null} empty={!devices.data?.length}>
      <div className="module-records">{devices.data?.map((item) => <article className="module-record" key={String(item.id)}>
        <div className="record-copy"><strong>{String(item.name)}</strong><p>{String(item.endpoint)}</p><small>{String(item.status)} · last seen {item.lastSeenAt ? new Date(Number(item.lastSeenAt)).toLocaleString() : "never"} · HTTP {String(item.lastStatusCode ?? "—")}</small></div>
        <div className="record-meta"><button className="secondary-button" onClick={() => setHistoryDeviceId(historyDeviceId === String(item.id) ? "" : String(item.id))}>History</button>{canWrite && <><button className="secondary-button" disabled={check.isPending} onClick={() => check.mutate(String(item.id))}>Ping now</button><button className="secondary-button" onClick={() => { setEditingDeviceId(String(item.id)); setName(String(item.name)); setEndpoint(String(item.endpoint)); setAllowLocal(Boolean(item.allowLocal)); }}>Edit</button><button className="secondary-button" disabled={remove.isPending} onClick={() => remove.mutate(String(item.id))}>Request deletion</button></>}</div>
      </article>)}</div>
    </State>
    {check.error && <p className="form-error">{check.error.message}</p>}{remove.error && <p className="form-error">{remove.error.message}</p>}
    {remove.isSuccess && <p className="success-text" role="status">Device deletion request is waiting in Needs You for approval.</p>}
    {historyDeviceId && <State loading={history.isLoading} error={history.error as Error | null} empty={!history.data?.length}>
      <ul className="suppression-list">{history.data?.map((item, index) => <li key={`${String(item.checkedAt)}-${index}`}><strong>{item.ok ? "Online" : "Offline"} · HTTP {String(item.statusCode ?? "—")}</strong><span>{String(item.latencyMs)} ms · {new Date(Number(item.checkedAt)).toLocaleString()} {item.error ? `· ${String(item.error)}` : ""}</span></li>)}</ul>
    </State>}
  </section>;
}

export { Phase4Page };
