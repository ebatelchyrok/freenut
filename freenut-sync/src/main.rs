#[tokio::main]
async fn main() {
  std::process::exit(freenut_sync::run().await);
}
