import type { WalletRepositoryPort } from '../ports/wallet.repository.port';
import type { WalletResponseDto } from '../dto/wallet.dto';
import { WalletNotFoundError } from '../../domain/errors/domain.error';

export class GetWalletUseCase {
  constructor(private readonly repository: WalletRepositoryPort) {}

  async execute(walletId: string): Promise<WalletResponseDto> {
    const wallet = await this.repository.findById(walletId);

    if (!wallet) {
      throw new WalletNotFoundError();
    }

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
    };
  }
}
