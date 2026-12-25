import { hasSentinelCredentials } from "../src/server/sentinel";

type VercelResponse = {
  status: (status: number) => VercelResponse;
  json: (body: unknown) => void;
};

export default function handler(_req: unknown, res: VercelResponse) {
  res.status(200).json({
    configured: hasSentinelCredentials({
      COPERNICUS_CLIENT_ID: process.env.COPERNICUS_CLIENT_ID,
      COPERNICUS_CLIENT_SECRET: process.env.COPERNICUS_CLIENT_SECRET,
      SENTINELHUB_CLIENT_ID: process.env.SENTINELHUB_CLIENT_ID,
      SENTINELHUB_CLIENT_SECRET: process.env.SENTINELHUB_CLIENT_SECRET,
    }),
  });
}
