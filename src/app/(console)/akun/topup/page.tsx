import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import { walletBotUrl } from "@/lib/wallet/bot-url";

export default function ConsoleTopupPage() {
  return <BuyerWalletPanel botUrl={walletBotUrl("wallet")} topup />;
}
