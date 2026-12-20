type Service = "application" | "logistics" | "evaluation";

type ApiOptions = RequestInit & {
  token?: string;
  adminKey?: string;
};

export async function api<T>(
  service: Service,
  path: string,
  options: ApiOptions = {}
): Promise<T> {
  const { token, adminKey, ...init } = options;

  const headers = new Headers(init.headers);

  if (typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (adminKey) {
    headers.set("x-admin-key", adminKey);
  }

  const response = await fetch(
    `/api/${service}${path}`,
    {
      ...init,
      headers,
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.message ?? "Request failed"
    );
  }

  return data as T;
}