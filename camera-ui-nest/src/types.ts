export interface NestConfig {
  projectId?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  cloudProjectId?: string;
  topic?: string;
}

export interface NestSignInValues extends NestConfig {
  redirect?: string;
}
