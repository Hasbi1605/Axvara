import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import { walletBotUrl } from "@/lib/wallet/bot-url";

export default function ConsoleSaldoPage() {
  return <BuyerWalletPanel botUrl={walletBotUrl("wallet")} />;
}
