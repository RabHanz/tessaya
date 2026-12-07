import { TessayaRpcGroup } from "@t3tools/tessaya-contracts";
import * as Effect from "effect/Effect";
import { RpcClient } from "effect/rpc";

import { WsRpcClientGroup } from "./clientGroup.ts";

// Baton (0005-client-rpc.patch): its `fabric.*` group rides the same socket.
export const makeWsRpcProtocolClient = RpcClient.make(WsRpcClientGroup.merge(TessayaRpcGroup));
type RpcClientFactory = typeof makeWsRpcProtocolClient;
export type WsRpcProtocolClient =
  RpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

// A server busy for a few seconds stops answering pings. Allow 15 seconds
// without any frame before dropping the socket.
export const PING_TIMEOUT = "15 seconds";
